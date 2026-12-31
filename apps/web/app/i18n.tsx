'use client';

/**
 * Client-side locale wiring for the web app (packages/core owns the dictionary).
 *
 * The root layout picks the locale from the `jm_locale` cookie, so the server
 * renders the right language, digits and writing direction; this provider is the
 * client half of that contract: it keeps `<html lang dir>` in sync while
 * switching, writes the cookie back so the next server render agrees, and
 * exposes bound `t`/`num`/`date` helpers so pages never format by hand.
 * Persian stays the default.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_LOCALE,
  dir as dirOf,
  formatDate,
  formatDateTime,
  formatNumber,
  isLocale,
  LOCALE_COOKIE,
  LOCALE_STORAGE_KEY,
  localeTag,
  t as translate,
  type Locale,
  type MessageKey,
  type MessageParams,
} from '@kanzhe/core';

interface LocaleCtxValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggle: () => void;
  t: (key: MessageKey, params?: MessageParams) => string;
  /** Numbers in the locale's digits (Persian digits for fa). */
  num: (value: number, options?: Intl.NumberFormatOptions) => string;
  /** A date in the locale's calendar (Jalali for fa). */
  date: (value: string | number | Date, options?: Intl.DateTimeFormatOptions) => string;
  /** Date + time, for ledgers. */
  dateTime: (value: string | number | Date) => string;
  dir: 'rtl' | 'ltr';
}

const fallback = <K extends MessageKey>(key: K, params?: MessageParams) =>
  translate(DEFAULT_LOCALE, key, params);

const LocaleCtx = createContext<LocaleCtxValue>({
  locale: DEFAULT_LOCALE,
  setLocale: () => {},
  toggle: () => {},
  t: fallback,
  num: (value) => formatNumber(DEFAULT_LOCALE, value),
  date: (value, options) => formatDate(DEFAULT_LOCALE, value, options),
  dateTime: (value) => formatDateTime(DEFAULT_LOCALE, value),
  dir: dirOf(DEFAULT_LOCALE),
});

export function LocaleProvider({ initial, children }: { initial?: Locale; children: React.ReactNode }) {
  /** The server already picked the locale from the cookie, so the first paint is correct. */
  const [locale, setLocaleState] = useState<Locale>(initial ?? DEFAULT_LOCALE);

  // A stored choice the cookie could not carry (private mode, blocked write)
  // still wins, so a returning visitor keeps their language.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
      // Compare against the live value inside the updater so this stays a
      // mount-only bootstrap that needs no `locale` dependency.
      if (saved && isLocale(saved)) setLocaleState((cur) => (saved !== cur ? saved : cur));
    } catch {
      /* private mode / storage disabled — keep the cookie's choice */
    }
  }, []);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      /* ignore persistence failures */
    }
    // Read on the next server render too: lang, dir and metadata come from here.
    try {
      document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
    } catch {
      /* cookies disabled — localStorage still carries the choice */
    }
  }, []);

  const toggle = useCallback(() => setLocale(locale === 'fa' ? 'en' : 'fa'), [locale, setLocale]);

  useEffect(() => {
    const el = document.documentElement;
    el.lang = localeTag(locale);
    el.dir = dirOf(locale);
  }, [locale]);

  const value = useMemo<LocaleCtxValue>(
    () => ({
      locale,
      setLocale,
      toggle,
      t: (key, params) => translate(locale, key, params),
      num: (n, options) => formatNumber(locale, n, options),
      date: (value, options) => formatDate(locale, value, options),
      dateTime: (value) => formatDateTime(locale, value),
      dir: dirOf(locale),
    }),
    [locale, setLocale, toggle],
  );

  return <LocaleCtx.Provider value={value}>{children}</LocaleCtx.Provider>;
}

export function useLocale(): LocaleCtxValue {
  return useContext(LocaleCtx);
}

/** The first focusable element — translated live, unlike static layout copy. */
export function SkipLink() {
  const { t } = useLocale();
  // Some shells render `<main id="stage">` (KanzheShell) while others render
  // `<main id="main">`; point the link at whichever main landmark this page
  // actually has and make it focusable for keyboard users.
  const [targetId, setTargetId] = useState('main');
  useEffect(() => {
    // Pick the OUTERMOST main: pages rendered inside the shell render their own
    // <main id="main">, which would otherwise nest two main landmarks and point
    // the skip link at the inner one.
    const target = [...document.querySelectorAll('main')].find((m) => !m.parentElement?.closest('main')) ?? document.querySelector('main');
    if (!target) return;
    if (!target.id) target.id = 'main';
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    setTargetId(target.id);
  }, []);
  return (
    <a href={`#${targetId}`} className="skip-link">
      {t('skipToContent')}
    </a>
  );
}

/** A tiny `FA/EN` switch that preserves the surrounding button styling. */
export function LocaleToggle({ style }: { style?: React.CSSProperties }) {
  const { locale, toggle, t } = useLocale();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={locale === 'en'}
      title={t('language')}
      aria-label={t('language')}
      style={style ?? toggleFallback}
    >
      {locale === 'fa' ? 'EN' : 'فا'}
    </button>
  );
}

const toggleFallback: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--fg)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '4px 10px',
  cursor: 'pointer',
  fontFamily: 'inherit',
};
