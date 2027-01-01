'use client';

import { useEffect, useState } from 'react';
import { kanzhePalettes, legacyPaletteMap } from '@kanzhe/design-tokens';
import { useLocale } from '../i18n';
import { WebFontPicker } from './WebFontPicker';

export type WebThemeMode = 'dark' | 'oled' | 'light';
export type WebPaletteId = 'crimson' | 'amber' | 'forest' | 'cobalt' | 'plum' | 'sand';

const MODES: Array<{ id: WebThemeMode; fa: string; en: string }> = [
  { id: 'dark', fa: 'تاریک', en: 'Dark' },
  { id: 'oled', fa: 'OLED', en: 'OLED' },
  { id: 'light', fa: 'روشن', en: 'Light' },
];

/** The six matte palettes of the Kanzhe shell. */
const PALETTES: Array<{ id: WebPaletteId; color: string; fa: string; en: string }> = [
  { id: 'crimson', color: kanzhePalettes.crimson.accent, fa: 'زرشکی', en: 'Crimson' },
  { id: 'amber', color: kanzhePalettes.amber.accent, fa: 'کهربایی', en: 'Amber' },
  { id: 'forest', color: kanzhePalettes.forest.accent, fa: 'سبز جنگلی', en: 'Forest' },
  { id: 'cobalt', color: kanzhePalettes.cobalt.accent, fa: 'آبی کبالت', en: 'Cobalt' },
  { id: 'plum', color: kanzhePalettes.plum.accent, fa: 'بادمجانی', en: 'Plum' },
  { id: 'sand', color: kanzhePalettes.sand.accent, fa: 'شنی', en: 'Sand' },
];

/** Old palette ids from the 5.x design migrate to the closest matte palette. */
const LEGACY_PALETTES: Record<string, WebPaletteId> = legacyPaletteMap;

/** Dispatched whenever the canonical appearance/theme changes. */
export const WEB_THEME_EVENT = 'jm-web-mode-changed';

/** The appearance stored for this browser, migrating legacy `jm_audio.theme=oled` once. */
export function readWebThemeMode(): WebThemeMode {
  try {
    const saved = localStorage.getItem('jm_web_mode');
    if (saved === 'dark' || saved === 'oled' || saved === 'light') return saved;
    const legacy = JSON.parse(localStorage.getItem('jm_audio') || '{}') as { theme?: string };
    if (legacy?.theme === 'oled') {
      localStorage.setItem('jm_web_mode', 'oled');
      return 'oled';
    }
    return 'dark';
  } catch {
    return 'dark';
  }
}

/** The palette stored for this browser, migrating a legacy 5.x palette id once. */
export function readWebPalette(): WebPaletteId {
  try {
    const saved = localStorage.getItem('jm_web_palette');
    if (saved && PALETTES.some((p) => p.id === saved)) return saved as WebPaletteId;
    if (saved && LEGACY_PALETTES[saved]) {
      const migrated = LEGACY_PALETTES[saved];
      localStorage.setItem('jm_web_palette', migrated);
      return migrated;
    }
    return 'crimson';
  } catch {
    return 'crimson';
  }
}

export function applyWebThemeMode(mode: WebThemeMode) {
  const el = document.documentElement;
  if (mode === 'dark') el.removeAttribute('data-theme');
  else el.setAttribute('data-theme', mode);
}

/** Persist + apply the canonical mode and tell every listener (player, picker) about it. */
export function setWebThemeMode(mode: WebThemeMode) {
  applyWebThemeMode(mode);
  try { localStorage.setItem('jm_web_mode', mode); } catch { /* storage blocked */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(WEB_THEME_EVENT));
}

function applyWebTheme(mode: WebThemeMode, palette: WebPaletteId) {
  const el = document.documentElement;
  applyWebThemeMode(mode);
  el.setAttribute('data-palette', palette);
  // Drop the brand-colour inline override so the palette CSS actually wins.
  el.style.removeProperty('--accent');
  el.style.removeProperty('--on-accent');
}

/** Persist + apply the palette for the active mode and notify every picker. */
export function setWebPalette(palette: WebPaletteId) {
  try { localStorage.setItem('jm_web_palette', palette); } catch { /* storage blocked */ }
  applyWebTheme(readWebThemeMode(), palette);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(WEB_THEME_EVENT));
}

export function WebThemePicker() {
  const { locale } = useLocale();
  const [mode, setMode] = useState<WebThemeMode>('dark');
  const [palette, setPalette] = useState<WebPaletteId>('crimson');

  useEffect(() => {
    try {
      const m = readWebThemeMode();
      const p = readWebPalette();
      setMode(m);
      setPalette(p);
      applyWebTheme(m, p);
    } catch { /* ignore */ }
    const sync = () => {
      try { setMode(readWebThemeMode()); setPalette(readWebPalette()); } catch { /* ignore */ }
    };
    window.addEventListener(WEB_THEME_EVENT, sync);
    return () => window.removeEventListener(WEB_THEME_EVENT, sync);
  }, []);

  const chooseMode = (next: WebThemeMode) => {
    setMode(next);
    setWebThemeMode(next);
    applyWebTheme(next, readWebPalette());
  };

  const choosePalette = (next: WebPaletteId) => {
    setPalette(next);
    setWebPalette(next);
  };

  return (
    <div className="jm-theme-picker">
      <div className="jm-theme-modes" role="group" aria-label={locale === 'fa' ? 'حالت نمایش' : 'Display mode'}>
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => chooseMode(m.id)}
            data-active={mode === m.id ? 'true' : undefined}
            className="jm-theme-mode"
          >
            {locale === 'fa' ? m.fa : m.en}
          </button>
        ))}
      </div>
      <div className="jm-theme-swatches" role="group" aria-label={locale === 'fa' ? 'رنگ تأکید' : 'Accent colour'}>
        {PALETTES.map((p) => (
          <button
            key={p.id}
            type="button"
            title={locale === 'fa' ? p.fa : p.en}
            aria-label={locale === 'fa' ? p.fa : p.en}
            aria-pressed={palette === p.id}
            onClick={() => choosePalette(p.id)}
            data-active={palette === p.id ? 'true' : undefined}
            className="jm-theme-swatch"
            style={{ background: p.color }}
          />
        ))}
      </div>
      <div className="jm-theme-font">
        <span className="jm-theme-font-label">{locale === 'fa' ? 'فونت رابط' : 'Interface font'}</span>
        <WebFontPicker />
      </div>
    </div>
  );
}
