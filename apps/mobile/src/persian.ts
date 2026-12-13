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

const PERSIAN_DIGITS_MAP: Record<string, string> = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

/** Fold Arabic/Persian glyphs, digits, diacritics, and ZWNJ for local search. */
export function foldSearch(text: string | null | undefined): string {
  if (!text) return '';
  return normalizePersian(text)
    .replace(/[ىئ]/g, 'ی')
    .replace(/[ةۀ]/g, 'ه')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[۰-۹٠-٩]/g, (d) => PERSIAN_DIGITS_MAP[d] ?? d)
    .replace(/\u200C/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatPersianTime(ms: number): string {
  const safeMs = Number.isFinite(ms) ? ms : 0;
  const totalSec = Math.max(0, Math.floor(safeMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return toPersianDigits(`${mins}:${secs < 10 ? '0' : ''}${secs}`);
}
