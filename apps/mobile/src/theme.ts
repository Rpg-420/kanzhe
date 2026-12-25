/**
 * Canonical mobile design tokens + Dynamic Theme & Color Palette Provider
 * supporting Dark, Pure OLED Black, and Light modes with 6 curated accent palettes.
 *
 * SINGLE SOURCE: every colour / numeric value comes from
 * `@kanzhe/design-tokens` (packages/design-tokens). This file no longer
 * redeclares theme or palette literals — it only adapts the canonical tokens to
 * the mobile `Theme` shape its consumers read, keeps the palette picker labels,
 * and owns the theme-persistence plumbing (SecureStore via settings-store).
 *
 * PRESERVED: native RTL (handled by RN / MainApplication.kt), native font
 * scaling (sizes are base logical px and are NOT multiplied by
 * PixelRatio.getFontScale() — the OS already applies it), and theme persistence.
 */
import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  getAppSettings,
  loadAppSettings,
  subscribeAppSettings,
  updateAppSettings,
  type PaletteId,
  type ThemeMode,
} from './settings-store';
import {
  accentFor,
  accentPalettes,
  themes as tokenThemes,
  TOUCH_TARGET,
  rn,
} from '@kanzhe/design-tokens';

/** Per-track ambient glow palette (stage colour, never the action accent). */
export const AMBIENT_COLORS = ['#e11d48', '#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#a855f7'] as const;

/** Deterministic ambient colour for a track: same song, same glow. */
export function ambientForTrack(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return AMBIENT_COLORS[hash % AMBIENT_COLORS.length]!;
}

/** Numeric design tokens (space / radius / fontSize / fontWeight / motionMs / zIndex)
 *  and the 48px minimum touch target, straight from the RN adapter. */
export { rn, TOUCH_TARGET };

export interface Theme {
  mode: ThemeMode;
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  card: string;
  border: string;
  onAccent: string;
  placeholder: string;
  danger: string;
  surfaceElevated: string;
  glass: string;
  overlay: string;
  accentSoft: string;
  /** Accent used as normal-size text on the page background (per-theme variant). */
  accentText: string;
  warning: string;
  /** Text that sits on the dark scrim/overlay (always light, on every mode). */
  onOverlay: string;
}

export interface PalettePreset {
  id: PaletteId;
  labelFa: string;
  labelEn: string;
  accent: string;
  onAccent: string;
  accentSoft: string;
  warning: string;
}

/** Mobile-only per-mode surfaces (glass / overlay / placeholder / warning).
 *  `bg / fg / muted / card / border / danger / surfaceElevated` come from the
 *  canonical `themes` in design-tokens; these are the RN-only extras. */
const MODE_EXTRAS: Record<ThemeMode, {
  placeholder: string;
  glass: string;
  overlay: string;
  warning: string;
}> = {
  dark: {
    placeholder: '#6b7280',
    glass: 'rgba(14, 17, 22, 0.94)',
    overlay: 'rgba(0, 0, 0, 0.72)',
    warning: '#e8a33d',
  },
  oled: {
    placeholder: '#6b7280',
    glass: 'rgba(0, 0, 0, 0.96)',
    overlay: 'rgba(0, 0, 0, 0.84)',
    warning: '#e8a33d',
  },
  light: {
    placeholder: '#9ca3af',
    glass: 'rgba(255, 255, 255, 0.95)',
    overlay: 'rgba(17, 24, 39, 0.45)',
    warning: '#b26a00',
  },
};

/** Mobile-only per-palette warning colour. Not a canonical token (the canonical
 *  `themes[].warning` is a theme-level value), so it stays here unchanged. */
const PALETTE_WARNINGS: Record<PaletteId, string> = {
  crimson: '#f59e0b',
  teal: '#e8a33d',
  violet: '#f59e0b',
  sunset: '#eab308',
  rose: '#f59e0b',
  ocean: '#eab308',
  emerald: '#f59e0b',
};

/** Palette-picker labels; accent/onAccent/accentSoft are read from the canonical
 *  palettes, never duplicated here. The canonical palette keys are the same six
 *  names as the settings-store `PaletteId`. */
const PALETTE_KEYS = Object.keys(accentPalettes) as PaletteId[];

const PALETTE_LABELS: Record<PaletteId, { labelFa: string; labelEn: string }> = {
  crimson: { labelFa: 'زرشکی کانژه', labelEn: 'Kanzhe Crimson' },
  teal: { labelFa: 'فیروزه‌ای', labelEn: 'Kanzhe Teal' },
  violet: { labelFa: 'بنفش نئون', labelEn: 'Neon Violet' },
  sunset: { labelFa: 'طلایی غروب', labelEn: 'Sunset Gold' },
  rose: { labelFa: 'رز یاقوتی', labelEn: 'Ruby Rose' },
  ocean: { labelFa: 'آبی اقیانوس', labelEn: 'Ocean Blue' },
  emerald: { labelFa: 'سبز زمردی', labelEn: 'Emerald' },
};

export const COLOR_PALETTES: PalettePreset[] = PALETTE_KEYS.map((id) => {
  const pal = accentPalettes[id]!;
  const labels = PALETTE_LABELS[id] ?? { labelFa: id, labelEn: id };
  return {
    id,
    labelFa: labels.labelFa,
    labelEn: labels.labelEn,
    accent: pal.accent,
    onAccent: pal.onAccent,
    accentSoft: pal.accentSoft,
    warning: PALETTE_WARNINGS[id],
  };
});

export function resolveTheme(mode: ThemeMode, paletteId: PaletteId): Theme {
  const t = tokenThemes[mode] ?? tokenThemes.dark;
  const extras = MODE_EXTRAS[mode] ?? MODE_EXTRAS.dark;
  const pal = COLOR_PALETTES.find((p) => p.id === paletteId) ?? COLOR_PALETTES[0]!;
  // accentFor() is the canonical resolver: on light it swaps in the darker
  // `lightAccent` fill (measured) so pale accents still read on near-white.
  const resolved = accentFor(mode, paletteId);
  return {
    mode,
    bg: t.bg,
    fg: t.fg,
    muted: t.muted,
    card: t.card,
    border: t.border,
    danger: t.danger,
    surfaceElevated: t.surfaceElevated,
    placeholder: extras.placeholder,
    glass: extras.glass,
    overlay: extras.overlay,
    warning: extras.warning,
    accent: resolved.accent,
    accentSoft: resolved.accentSoft,
    accentText: accentPalettes[paletteId]?.accentText[mode] ?? resolved.accent,
    onAccent: pal.onAccent,
    onOverlay: '#ffffff',
  };
}

export const theme: Theme = resolveTheme('dark', 'crimson');

interface ThemeContextValue {
  theme: Theme;
  mode: ThemeMode;
  paletteId: PaletteId;
  revision: number;
  setMode: (mode: ThemeMode) => void;
  setPaletteId: (paletteId: PaletteId) => void;
}

const ThemeCtx = createContext<ThemeContextValue>({
  theme,
  mode: 'dark',
  paletteId: 'crimson',
  revision: 0,
  setMode: () => { },
  setPaletteId: () => { },
});

export function AppThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => getAppSettings().themeMode);
  const [paletteId, setPaletteState] = useState<PaletteId>(() => getAppSettings().paletteId);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const sync = () => {
      const s = getAppSettings();
      Object.assign(theme, resolveTheme(s.themeMode, s.paletteId));
      setModeState(s.themeMode);
      setPaletteState(s.paletteId);
      setRevision((r) => r + 1);
    };
    void loadAppSettings().then(sync);
    return subscribeAppSettings(sync);
  }, []);

  const setMode = (nextMode: ThemeMode) => {
    Object.assign(theme, resolveTheme(nextMode, paletteId));
    setModeState(nextMode);
    setRevision((r) => r + 1);
    void updateAppSettings({ themeMode: nextMode });
  };

  const setPaletteId = (nextPal: PaletteId) => {
    Object.assign(theme, resolveTheme(mode, nextPal));
    setPaletteState(nextPal);
    setRevision((r) => r + 1);
    void updateAppSettings({ paletteId: nextPal });
  };

  return React.createElement(
    ThemeCtx.Provider,
    {
      value: {
        theme: resolveTheme(mode, paletteId),
        mode,
        paletteId,
        revision,
        setMode,
        setPaletteId,
      },
    },
    children,
  );
}

export function useAppTheme(): ThemeContextValue {
  return useContext(ThemeCtx);
}
