'use client';

/**
 * Client-side locale wiring for the web app (packages/core owns the dictionary).
 *
 * The provider is the single source of truth for the active locale: it persists
 * the choice to `localStorage`, keeps `<html lang dir>` in sync (so screen
 * readers and RTL layout follow the switch), and exposes bound `t`/`num`/`date`
 * helpers so pages never format digits or dates by hand. Persian stays the
 * default.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_LOCALE,
  dir as dirOf,
  formatDate,
  formatDateTime,
  formatNumber,
  isLocale,
  localeTag,
  t as translate,
  type Locale,
  type MessageKey,
  type MessageParams,
} from '@jamiomusic/core';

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

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(DEFAULT_LOCALE);

  // Restore the persisted choice after hydration (SSR always renders Persian).
  useEffect(() => {
    try {
      const saved = localStorage.getItem('jm_locale');
      if (saved && isLocale(saved)) setLocaleState(saved);
    } catch {
      /* private mode / storage disabled — keep the default */
    }
  }, []);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem('jm_locale', next);
    } catch {
      /* ignore persistence failures */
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
  return (
    <a href="#main" className="skip-link">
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
