'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '../i18n';
import {
  DEFAULT_WEB_FONT,
  WEB_FONT_OPTIONS,
  WEB_FONT_STORAGE_KEY,
  resolveWebFont,
  webFontOption,
  type WebFontId,
} from '../web-fonts';

/** Dispatched whenever the chosen UI font changes. */
export const WEB_FONT_EVENT = 'jm-web-font-changed';

export function readWebFont(): WebFontId {
  try {
    return resolveWebFont(localStorage.getItem(WEB_FONT_STORAGE_KEY));
  } catch {
    return DEFAULT_WEB_FONT;
  }
}

export function applyWebFont(id: WebFontId) {
  document.documentElement.setAttribute('data-font', id);
}

export function setWebFont(id: WebFontId) {
  applyWebFont(id);
  try { localStorage.setItem(WEB_FONT_STORAGE_KEY, id); } catch { /* storage blocked */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(WEB_FONT_EVENT));
}

/**
 * Font chooser with a live Persian/Latin/number preview. Applies immediately
 * and persists for reloads; shared by the appearance popover and settings.
 */
export function WebFontPicker({ compact = false }: { compact?: boolean }) {
  const { locale } = useLocale();
  const fa = locale === 'fa';
  const [font, setFont] = useState<WebFontId>(DEFAULT_WEB_FONT);

  useEffect(() => {
    setFont(readWebFont());
    const sync = () => setFont(readWebFont());
    window.addEventListener(WEB_FONT_EVENT, sync);
    return () => window.removeEventListener(WEB_FONT_EVENT, sync);
  }, []);

  const choose = (next: WebFontId) => {
    setFont(next);
    setWebFont(next);
  };

  const active = webFontOption(font);
  const previewFamily = "'" + active.en + "', 'Segoe UI', Tahoma, system-ui, sans-serif";

  return (
    <div className={compact ? 'jm-font-picker jm-font-picker-compact' : 'jm-font-picker'}>
      <div className="jm-font-options" role="group" aria-label={fa ? 'فونت رابط' : 'Interface font'}>
        {WEB_FONT_OPTIONS.map((option) => {
          const isActive = option.id === font;
          return (
            <button
              key={option.id}
              type="button"
              className="jm-font-option"
              aria-pressed={isActive}
              data-active={isActive ? 'true' : undefined}
              style={isActive ? { fontFamily: "'" + option.en + "'" } : undefined}
              onClick={() => choose(option.id)}
            >
              <span className="jm-font-option-name">{fa ? option.fa : option.en}</span>
              <span className="jm-font-option-en" dir="ltr">{fa ? option.en : option.fa}</span>
            </button>
          );
        })}
      </div>
      <div className="jm-font-preview" data-testid="font-preview" style={{ fontFamily: previewFamily }}>
        <span className="jm-font-preview-fa">کانژه، صدای موسیقی ایران ۱۴۰۵</span>
        <span className="jm-font-preview-en" dir="ltr">Kanzhe Radio 2026 · 128 kbps</span>
      </div>
      <button
        type="button"
        className="jm-font-reset"
        onClick={() => choose(DEFAULT_WEB_FONT)}
        disabled={font === DEFAULT_WEB_FONT}
      >
        {fa ? 'بازگشت به فونت پیش‌فرض (ایران‌سنس)' : 'Reset to default font (IRANSans)'}
      </button>
    </div>
  );
}
