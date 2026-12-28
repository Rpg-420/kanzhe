/**
 * Profile date helpers.
 *
 * Birth dates are stored by the API as a calendar ISO string `YYYY-MM-DD`
 * (no time zone). In the UI the listener reads and types them in the Jalali
 * (Solar Hijri) calendar, so both directions live here and are shared by the
 * profile hero and the account panel.
 */
import { formatJalali, toGregorian, toJalali } from '@kanzhe/core';

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** Convert Persian/Arabic-Indic digits to ASCII so input can be typed either way. */
export function asciiDigits(raw: string): string {
  return raw
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

function isoFromGregorian(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** «۱۹ شهریور ۱۳۷۰» (fa) / «1991/09/10» (en); null when unset or malformed. */
export function formatBirthDate(iso: string | null | undefined, fa: boolean): string | null {
  if (!iso) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isoFromGregorian(year, month, day)) return null;
  if (fa) {
    // Noon UTC lands on the same calendar date in Tehran for every Gregorian date.
    try {
      return formatJalali(new Date(Date.UTC(year, month - 1, day, 12)));
    } catch {
      return null;
    }
  }
  return `${match[1]}/${match[2]}/${match[3]}`;
}

/** ISO birth date → editable Jalali numeric text «۱۳۷۰/۰۶/۱۹». */
export function birthDateToInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return '';
  try {
    const { jy, jm, jd } = toJalali(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)));
    return `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

/**
 * Parse a typed birth date. Accepts Jalali (`1370/06/19`) and Gregorian
 * (`1991-09-10`) with Persian or Latin digits; an empty value clears the field.
 * Years below 1600 are read as Jalali, everything else as Gregorian.
 */
export function parseBirthDateInput(raw: string): { ok: true; iso: string | null } | { ok: false } {
  const value = asciiDigits(raw.trim());
  if (!value) return { ok: true, iso: null };
  const parts = value.split(/[\/\-.\s]+/).map((part) => Number(part));
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return { ok: false };
  const [first, second, third] = parts as [number, number, number];
  let gy: number;
  let gm: number;
  let gd: number;
  if (first < 1600) {
    try {
      const gregorian = toGregorian(first, second, third);
      gy = gregorian.getFullYear();
      gm = gregorian.getMonth() + 1;
      gd = gregorian.getDate();
    } catch {
      return { ok: false };
    }
  } else {
    gy = first;
    gm = second;
    gd = third;
  }
  const iso = isoFromGregorian(gy, gm, gd);
  if (!iso) return { ok: false };
  const todayIso = new Date().toISOString().slice(0, 10);
  if (gy < 1900 || iso > todayIso) return { ok: false };
  return { ok: true, iso };
}
