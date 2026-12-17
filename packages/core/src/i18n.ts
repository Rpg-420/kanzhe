/**
 * i18n — the shared locale contract. Persian-first, with English as the second
 * locale. Apps render with `dir(locale)`, look strings up with
 * `t(locale, key, params)`, and format every number/date through the helpers
 * here so no page hand-rolls Persian vs Latin digits.
 *
 * The catalog itself lives in `messages.ts`; Persian defines `MessageKey`, so a
 * key without an English translation does not compile.
 */
import { messages, type MessageKey } from './messages';

export { messages };
export type { MessageKey } from './messages';

export type Locale = 'fa' | 'en';

export const LOCALES: readonly Locale[] = ['fa', 'en'];

export const DEFAULT_LOCALE: Locale = 'fa';

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

/** Where the locale lives: a cookie the server can read, plus a local mirror. */
export const LOCALE_COOKIE = 'jm_locale';
export const LOCALE_STORAGE_KEY = 'jm_locale';

/** Cookie/storage values are untrusted input: anything odd means "Persian". */
export function resolveLocale(value: string | null | undefined): Locale {
  return value && isLocale(value) ? value : DEFAULT_LOCALE;
}

/** Writing direction for a locale. */
export function dir(locale: Locale): 'rtl' | 'ltr' {
  return locale === 'fa' ? 'rtl' : 'ltr';
}

/** BCP-47 tag for `Intl.*` and `toLocaleString`. */
export function localeTag(locale: Locale): string {
  return locale === 'fa' ? 'fa-IR' : 'en-US';
}

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/**
 * `Intl` formatters are expensive to construct (locale resolution + ICU data
 * lookup) and every render of a list used to build a fresh one. Cache them by
 * their full configuration — the same handful of option objects are used
 * everywhere, so the cache stays tiny; the cap only guards a caller that builds
 * a new options object per call.
 */
const FORMAT_CACHE_LIMIT = 64;
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function cachedNumberFormat(locale: Locale, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${options ? JSON.stringify(options) : ''}`;
  const cached = numberFormats.get(key);
  if (cached) return cached;
  if (numberFormats.size >= FORMAT_CACHE_LIMIT) numberFormats.clear();
  // Grouping is ON by default: User rules §3 require the «٬» separator for
  // user-facing counts. Callers that format an identifier/year pass
  // `useGrouping: false` explicitly.
  const formatter = new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', {
    useGrouping: true,
    ...options,
  });
  numberFormats.set(key, formatter);
  return formatter;
}

function cachedDateFormat(locale: Locale, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${localeTag(locale)}|${JSON.stringify(options)}`;
  const cached = dateFormats.get(key);
  if (cached) return cached;
  if (dateFormats.size >= FORMAT_CACHE_LIMIT) dateFormats.clear();
  // UI dates are pinned to Asia/Tehran (docs/PERSIAN-UI-RULES.md §3): the
  // server and a browser abroad must render the same calendar day.
  const formatter = new Intl.DateTimeFormat(localeTag(locale), { timeZone: 'Asia/Tehran', ...options });
  dateFormats.set(key, formatter);
  return formatter;
}

/** Persian (۰۱۲۳۴۵۶۷۸۹) digits for a string or number. */
export function faNum(value: number | string): string {
  return String(value).replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
}

/**
 * Locale-aware number for display. Persian uses Persian digits; English uses
 * grouped Latin digits (`Intl.NumberFormat`). Everything user-facing goes
 * through this instead of `toLocaleString` at the call site.
 */
export function formatNumber(
  locale: Locale,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  const formatted = cachedNumberFormat(locale, options).format(value);
  return locale === 'fa' ? faNum(formatted) : formatted;
}

/** Localized date (Jalali for fa-IR via Intl, Gregorian for en-US). */
export function formatDate(
  locale: Locale,
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return locale === 'fa' ? 'تاریخ نامعتبر' : 'Invalid date';
  return cachedDateFormat(locale, options).format(date);
}

/** Localized date + time, for ledgers and audit rows. */
export function formatDateTime(locale: Locale, value: string | number | Date): string {
  return formatDate(locale, value, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export type MessageParams = Record<string, string | number>;

/** Fill `{name}` placeholders; a missing param keeps the placeholder visible. */
export function formatMessage(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{([^}]+)\}/g, (match, name: string) =>
    params[name] === undefined ? match : String(params[name]),
  );
}

/** Look up a message; falls back to Persian, then the key itself. */
export function t(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const template = messages[locale]?.[key] ?? messages[DEFAULT_LOCALE][key] ?? key;
  return formatMessage(template, params);
}
