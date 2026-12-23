'use client';

import { useEffect, useState } from 'react';
import { accentPalettes } from '@jamiomusic/design-tokens';
import { useLocale } from '../i18n';

export type WebThemeMode = 'dark' | 'oled' | 'light';
export type WebPaletteId = 'teal' | 'violet' | 'sunset' | 'rose' | 'ocean' | 'emerald';

const MODES: Array<{ id: WebThemeMode; key: 'themeDark' | 'themeOled' | 'themeLight' }> = [
  { id: 'dark', key: 'themeDark' },
  { id: 'oled', key: 'themeOled' },
  { id: 'light', key: 'themeLight' },
];

const PALETTE_KEY: Record<WebPaletteId, 'paletteTeal' | 'paletteViolet' | 'paletteSunset' | 'paletteRose' | 'paletteOcean' | 'paletteEmerald'> = {
  teal: 'paletteTeal', violet: 'paletteViolet', sunset: 'paletteSunset', rose: 'paletteRose', ocean: 'paletteOcean', emerald: 'paletteEmerald',
};

const PALETTE_LABEL_KEYS: Record<WebPaletteId, 'paletteTeal' | 'paletteViolet' | 'paletteSunset' | 'paletteRose' | 'paletteOcean' | 'paletteEmerald'> = {
  teal: 'paletteTeal',
  violet: 'paletteViolet',
  sunset: 'paletteSunset',
  rose: 'paletteRose',
  ocean: 'paletteOcean',
  emerald: 'paletteEmerald',
};

/**
 * The swatch colour is read from the token package, not typed in here: this file
 * used to carry its own copy of the six hex values, so a palette change in
 * colors.ts silently left the picker showing the old colour.
 */
const PALETTES: Array<{ id: WebPaletteId; color: string; labelKey: (typeof PALETTE_LABEL_KEYS)[WebPaletteId] }> =
  (Object.keys(PALETTE_LABEL_KEYS) as WebPaletteId[]).map((id) => ({
    id,
    labelKey: PALETTE_LABEL_KEYS[id],
    color: accentPalettes[id].accent,
  }));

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
  const { t: tr } = useLocale();
  const [mode, setMode] = useState<WebThemeMode>('dark');
  const [palette, setPalette] = useState<WebPaletteId>('teal');

  useEffect(() => {
    try {
      const m = readWebThemeMode();
      const p = (localStorage.getItem('jm_web_palette') as WebPaletteId | null) ?? 'teal';
      setMode(m);
      setPalette(p);
      applyWebTheme(m, p);
    } catch { /* ignore */ }
    const sync = () => {
      try { setMode(readWebThemeMode()); setPalette((localStorage.getItem('jm_web_palette') as WebPaletteId | null) ?? 'teal'); } catch { /* ignore */ }
    };
    window.addEventListener(WEB_THEME_EVENT, sync);
    return () => window.removeEventListener(WEB_THEME_EVENT, sync);
  }, []);

  const chooseMode = (next: WebThemeMode) => {
    setMode(next);
    setWebThemeMode(next);
    const activePalette = (localStorage.getItem('jm_web_palette') as WebPaletteId | null) ?? 'teal';
    applyWebTheme(next, activePalette);
  };

  const choosePalette = (next: WebPaletteId) => {
    setPalette(next);
    setWebPalette(next);
  };

  return (
    <div className="jm-theme-picker">
      <div className="jm-theme-modes" role="group" aria-label={tr('displayModeLabel')}>
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => chooseMode(m.id)}
            data-active={mode === m.id ? 'true' : undefined}
            className="jm-theme-mode"
          >
            {tr(m.key)}
          </button>
        ))}
      </div>
      <div className="jm-theme-swatches" role="group" aria-label={tr('accentColorLabel')}>
        {PALETTES.map((p) => (
          <button
            key={p.id}
            type="button"
            title={tr(PALETTE_KEY[p.id])}
            aria-label={tr(PALETTE_KEY[p.id])}
            aria-pressed={palette === p.id}
            onClick={() => choosePalette(p.id)}
            data-active={palette === p.id ? 'true' : undefined}
            className="jm-theme-swatch"
            style={{ background: p.color }}
          />
        ))}
      </div>
    </div>
  );
}
