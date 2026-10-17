'use client';

/**
 * Client-side locale wiring for the web app (packages/core owns the dictionary).
 *
 * The provider is the single source of truth for the active locale: it persists
 * the choice to `localStorage`, keeps `<html lang dir>` in sync (so screen
 * readers and RTL layout follow the switch), and exposes a bound `t()` so pages
 * don't have to import the raw dictionary helper. Persian stays the default.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_LOCALE,
  dir as dirOf,
  isLocale,
  localeTag,
  t as translate,
  type Locale,
  type MessageKey,
} from '@jamiomusic/core';

interface LocaleCtxValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggle: () => void;
  t: (key: MessageKey) => string;
  dir: 'rtl' | 'ltr';
}

const LocaleCtx = createContext<LocaleCtxValue>({
  locale: DEFAULT_LOCALE,
  setLocale: () => {},
  toggle: () => {},
  t: (key) => translate(DEFAULT_LOCALE, key),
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
    () => ({ locale, setLocale, toggle, t: (key) => translate(locale, key), dir: dirOf(locale) }),
    [locale, setLocale, toggle],
  );

  return <LocaleCtx.Provider value={value}>{children}</LocaleCtx.Provider>;
}

export function useLocale(): LocaleCtxValue {
  return useContext(LocaleCtx);
}

/** A tiny `FA/EN` switch that preserves the surrounding button styling. */
export function LocaleToggle({ style }: { style?: React.CSSProperties }) {
  const { locale, toggle, t } = useLocale();
  return (
    <button type="button" onClick={toggle} title={t('language')} aria-label={t('language')} style={style}>
      {locale === 'fa' ? 'EN' : 'فا'}
    </button>
  );
}
