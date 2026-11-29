/**
 * Persian typography & localization helpers inspired by Easy-Fa, Farsify, and PersianLabs UI.
 * Keeps Persian numerals (۰-۹), standard Persian glyphs (ی/ک), and clean durations consistent.
 */

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'] as const;

export function toPersianDigits(input: string | number | null | undefined): string {
  if (input === null || input === undefined) return '';
  return String(input).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)] ?? d);
}

export function normalizePersian(text: string | null | undefined): string {
  if (!text) return '';
  return String(text).replace(/\u064A/g, '\u06CC').replace(/\u0643/g, '\u06A9');
}

export function formatPersianTime(ms: number): string {
  const safeMs = Number.isFinite(ms) ? ms : 0;
  const totalSec = Math.max(0, Math.floor(safeMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return toPersianDigits(`${mins}:${secs < 10 ? '0' : ''}${secs}`);
}
