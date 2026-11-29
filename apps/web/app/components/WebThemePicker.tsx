'use client';

import { useEffect, useState } from 'react';

export type WebThemeMode = 'dark' | 'oled' | 'light';
export type WebPaletteId = 'teal' | 'violet' | 'sunset' | 'rose' | 'ocean' | 'emerald';

const MODES: Array<{ id: WebThemeMode; label: string }> = [
  { id: 'dark', label: 'تاریک' },
  { id: 'oled', label: 'OLED' },
  { id: 'light', label: 'روشن' },
];

const PALETTES: Array<{ id: WebPaletteId; color: string; label: string }> = [
  { id: 'teal', color: '#1db9a3', label: 'فیروزه‌ای' },
  { id: 'violet', color: '#8b5cf6', label: 'بنفش' },
  { id: 'sunset', color: '#f97316', label: 'نارنجی' },
  { id: 'rose', color: '#ec4899', label: 'رز' },
  { id: 'ocean', color: '#3b82f6', label: 'آبی' },
  { id: 'emerald', color: '#10b981', label: 'زمردی' },
];

function applyWebTheme(mode: WebThemeMode, palette: WebPaletteId) {
  const el = document.documentElement;
  if (mode === 'dark') el.removeAttribute('data-theme');
  else el.setAttribute('data-theme', mode);
  el.setAttribute('data-palette', palette);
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
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 4 }}>
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => chooseMode(m.id)}
            style={{
              flex: 1,
              fontSize: 11,
              fontWeight: 700,
              padding: '5px 6px',
              borderRadius: 8,
              cursor: 'pointer',
              border: `1px solid ${mode === m.id ? 'var(--accent)' : 'var(--border)'}`,
              background: mode === m.id ? 'var(--accent)' : 'transparent',
              color: mode === m.id ? 'var(--on-accent)' : 'var(--muted)',
            }}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 6, justifyContent: 'space-between', alignItems: 'center' }}>
        {PALETTES.map((p) => (
          <button
            key={p.id}
            type="button"
            title={p.label}
            aria-label={p.label}
            onClick={() => choosePalette(p.id)}
            style={{
              width: 20,
              height: 20,
              borderRadius: '50%',
              background: p.color,
              cursor: 'pointer',
              border: palette === p.id ? '2px solid var(--fg)' : '2px solid transparent',
              boxShadow: palette === p.id ? '0 0 0 2px var(--accent)' : 'none',
            }}
          />
        ))}
      </div>
    </div>
  );
}
