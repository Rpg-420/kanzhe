'use client';

import { useEffect, useState } from 'react';
import { accentPalettes } from '@jamiomusic/design-tokens';

export type WebThemeMode = 'dark' | 'oled' | 'light';
export type WebPaletteId = 'teal' | 'violet' | 'sunset' | 'rose' | 'ocean' | 'emerald';

const MODES: Array<{ id: WebThemeMode; label: string }> = [
  { id: 'dark', label: 'تاریک' },
  { id: 'oled', label: 'OLED' },
  { id: 'light', label: 'روشن' },
];

const PALETTE_LABELS: Record<WebPaletteId, string> = {
  teal: 'فیروزه‌ای',
  violet: 'بنفش',
  sunset: 'نارنجی',
  rose: 'رز',
  ocean: 'آبی',
  emerald: 'زمردی',
};

/**
 * The swatch colour is read from the token package, not typed in here: this file
 * used to carry its own copy of the six hex values, so a palette change in
 * colors.ts silently left the picker showing the old colour.
 */
const PALETTES: Array<{ id: WebPaletteId; color: string; label: string }> =
  (Object.keys(PALETTE_LABELS) as WebPaletteId[]).map((id) => ({
    id,
    label: PALETTE_LABELS[id],
    color: accentPalettes[id].accent,
  }));

function applyWebTheme(mode: WebThemeMode, palette: WebPaletteId) {
  const el = document.documentElement;
  if (mode === 'dark') el.removeAttribute('data-theme');
  else el.setAttribute('data-theme', mode);
  el.setAttribute('data-palette', palette);
  // Drop the brand-colour inline override so the palette CSS actually wins.
  el.style.removeProperty('--accent');
  el.style.removeProperty('--on-accent');
}

export function WebThemePicker() {
  const [mode, setMode] = useState<WebThemeMode>('dark');
  const [palette, setPalette] = useState<WebPaletteId>('teal');

  useEffect(() => {
    try {
      const m = (localStorage.getItem('jm_web_mode') as WebThemeMode | null) ?? 'dark';
      const p = (localStorage.getItem('jm_web_palette') as WebPaletteId | null) ?? 'teal';
      setMode(m);
      setPalette(p);
      applyWebTheme(m, p);
    } catch { /* ignore */ }
  }, []);

  const chooseMode = (next: WebThemeMode) => {
    setMode(next);
    applyWebTheme(next, palette);
    try { localStorage.setItem('jm_web_mode', next); } catch { /* ignore */ }
  };

  const choosePalette = (next: WebPaletteId) => {
    setPalette(next);
    applyWebTheme(mode, next);
    try { localStorage.setItem('jm_web_palette', next); } catch { /* ignore */ }
  };

  return (
    <div className="jm-theme-picker">
      <div className="jm-theme-modes" role="group" aria-label="حالت نمایش">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => chooseMode(m.id)}
            data-active={mode === m.id ? 'true' : undefined}
            className="jm-theme-mode"
          >
            {m.label}
          </button>
        ))}
      </div>
      <div className="jm-theme-swatches" role="group" aria-label="رنگ اصلی">
        {PALETTES.map((p) => (
          <button
            key={p.id}
            type="button"
            title={p.label}
            aria-label={p.label}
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
