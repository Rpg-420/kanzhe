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

/* ── Gregorian ⇄ Jalali day conversion ─────────────────────────────────────
   The helpers above answer "which Persian year does this instant fall in"
   (yearly recaps). Everything below answers "what is the Persian date of this
   calendar day" — pickers, release dates, ledgers.

   Borkowski algorithm as published by jalaali-js, adapted from
   github.com/TronIsHere/vibefarsiui (`lib/jalali.ts`, MIT © 2026 VibeFarsi)
   so the whole product formats Persian dates through one implementation.
   Dependency-free; valid for Jalali years 1 … 3177. */

export type JalaliDate = { jy: number; jm: number; jd: number };

const div = (a: number, b: number) => Math.trunc(a / b);
const mod = (a: number, b: number) => a - Math.trunc(a / b) * b;

const BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];

function jalCal(jy: number) {
  const bl = BREAKS.length;
  const gy = jy + 621;
  let leapJ = -14;
  let jp = BREAKS[0]!;
  if (jy < jp || jy >= BREAKS[bl - 1]!) throw new RangeError(`Invalid Jalali year ${jy}`);
  let jump = 0;
  for (let i = 1; i < bl; i += 1) {
    const jm = BREAKS[i]!;
    jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  let leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

/** Julian day number of a Gregorian calendar date. */
function g2d(gy: number, gm: number, gd: number) {
  let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4) + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn: number) {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy: number, jm: number, jd: number) {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

function d2j(jdn: number): JalaliDate {
  const gy = d2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy);
  const jdn1f = g2d(gy, 3, r.march);
  let k = jdn - jdn1f;
  if (k >= 0) {
    if (k <= 185) return { jy, jm: 1 + div(k, 31), jd: mod(k, 31) + 1 };
    k -= 186;
  } else {
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  return { jy, jm: 7 + div(k, 30), jd: mod(k, 30) + 1 };
}

// Intl knows Tehran's historical offsets (DST was in force until 2022); a fixed
// +03:30 shift mis-dated instants created from local Dates in those years.
const tehranDayFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/**
 * Calendar day of `date` in Tehran time. Reading the local
 * `getFullYear/getMonth/getDate` made the output depend on the host timezone,
 * so a UTC server and a Tehran browser disagreed around midnight.
 */
function tehranCalendarDate(date: Date): { gy: number; gm: number; gd: number; weekday: number } {
  const parts = tehranDayFormatter.formatToParts(date);
  const gy = Number(parts.find((p) => p.type === 'year')?.value);
  const gm = Number(parts.find((p) => p.type === 'month')?.value);
  const gd = Number(parts.find((p) => p.type === 'day')?.value);
  return { gy, gm, gd, weekday: new Date(Date.UTC(gy, gm - 1, gd)).getUTCDay() };
}

/** Tehran calendar day of `date` as a Jalali date. */
export function toJalali(date: Date): JalaliDate {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('toJalali requires a valid Date');
  }
  const { gy, gm, gd } = tehranCalendarDate(date);
  return d2j(g2d(gy, gm, gd));
}

/** Jalali year/month/day → a local `Date` at 00:00. Rejects impossible dates. */
export function toGregorian(jy: number, jm: number, jd: number): Date {
  if (!Number.isInteger(jy) || !Number.isInteger(jm) || !Number.isInteger(jd)) {
    throw new RangeError('toGregorian requires integer jy/jm/jd');
  }
  if (jm < 1 || jm > 12) throw new RangeError(`Invalid Jalali month ${jm}`);
  const monthLength = jalaliMonthLength(jy, jm);
  if (jd < 1 || jd > monthLength) {
    throw new RangeError(`Invalid Jalali day ${jd} for ${jy}/${jm} (1..${monthLength})`);
  }
  const { gy, gm, gd } = d2g(j2d(jy, jm, jd));
  return new Date(gy, gm - 1, gd);
}

export function isLeapJalaliYear(jy: number) {
  return jalCal(jy).leap === 0;
}

export function jalaliMonthLength(jy: number, jm: number) {
  if (!Number.isInteger(jm) || jm < 1 || jm > 12) {
    throw new RangeError(`Invalid Jalali month ${jm}`);
  }
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return isLeapJalaliYear(jy) ? 30 : 29;
}

export const JALALI_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
export const JALALI_WEEKDAYS = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];
export const JALALI_WEEKDAYS_SHORT = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];

/** Persian week index: 0 = شنبه … 6 = جمعه, evaluated on the Tehran day. */
export function jalaliWeekday(date: Date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('jalaliWeekday requires a valid Date');
  }
  return (tehranCalendarDate(date).weekday + 1) % 7;
}

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
const faDigits = (n: number | string) => String(n).replace(/\d/g, (d) => FA_DIGITS[Number(d)]!);

/** «چهارشنبه، ۲۵ شهریور ۱۴۰۵» */
export function formatJalali(date: Date, opts: { weekday?: boolean; year?: boolean } = {}): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'تاریخ نامعتبر';
  const { jy, jm, jd } = toJalali(date);
  let day = `${faDigits(jd)} ${JALALI_MONTHS[jm - 1]}`;
  if (opts.year !== false) day += ` ${faDigits(jy)}`;
  return (opts.weekday ? `${JALALI_WEEKDAYS[jalaliWeekday(date)]}، ` : '') + day;
}

/** Numeric form «۱۴۰۵/۰۶/۲۵». */
export function formatJalaliNumeric(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'تاریخ نامعتبر';
  const { jy, jm, jd } = toJalali(date);
  return faDigits(`${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`);
}
