/**
 * Canonical mobile design tokens + Dynamic Theme & Color Palette Provider
 * supporting Dark, Pure OLED Black, and Light modes with 6 curated accent palettes.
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
  warning: string;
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

export const COLOR_PALETTES: PalettePreset[] = [
  {
    id: 'teal',
    labelFa: 'فیروزه‌ای',
    labelEn: 'Jamio Teal',
    accent: '#1db9a3',
    onAccent: '#04211d',
    accentSoft: 'rgba(29, 185, 163, 0.14)',
    warning: '#e8a33d',
  },
  {
    id: 'violet',
    labelFa: 'بنفش نئون',
    labelEn: 'Neon Violet',
    accent: '#8b5cf6',
    onAccent: '#ffffff',
    accentSoft: 'rgba(139, 92, 246, 0.16)',
    warning: '#f59e0b',
  },
  {
    id: 'sunset',
    labelFa: 'طلایی غروب',
    labelEn: 'Sunset Gold',
    accent: '#f97316',
    onAccent: '#ffffff',
    accentSoft: 'rgba(249, 115, 22, 0.16)',
    warning: '#eab308',
  },
  {
    id: 'rose',
    labelFa: 'رز یاقوتی',
    labelEn: 'Ruby Rose',
    accent: '#ec4899',
    onAccent: '#ffffff',
    accentSoft: 'rgba(236, 72, 153, 0.15)',
    warning: '#f59e0b',
  },
  {
    id: 'ocean',
    labelFa: 'آبی اقیانوس',
    labelEn: 'Ocean Blue',
    accent: '#3b82f6',
    onAccent: '#ffffff',
    accentSoft: 'rgba(59, 130, 246, 0.15)',
    warning: '#eab308',
  },
  {
    id: 'emerald',
    labelFa: 'سبز زمردی',
    labelEn: 'Emerald',
    accent: '#10b981',
    onAccent: '#032219',
    accentSoft: 'rgba(16, 185, 129, 0.15)',
    warning: '#f59e0b',
  },
];

const MODE_SURFACES: Record<ThemeMode, Omit<Theme, 'accent' | 'onAccent' | 'accentSoft' | 'warning'>> = {
  dark: {
    mode: 'dark',
    bg: '#0b0d10',
    fg: '#f2f4f8',
    muted: '#9aa3ad',
    card: '#14171c',
    border: '#23282f',
    placeholder: '#6b7280',
    danger: '#e05565',
    surfaceElevated: '#1b2028',
    glass: 'rgba(14, 17, 22, 0.94)',
    overlay: 'rgba(0, 0, 0, 0.72)',
  },
  oled: {
    mode: 'oled',
    bg: '#000000',
    fg: '#ffffff',
    muted: '#9aa3ad',
    card: '#0a0b0e',
    border: '#1c1f26',
    placeholder: '#6b7280',
    danger: '#ff4d5a',
    surfaceElevated: '#111318',
    glass: 'rgba(0, 0, 0, 0.96)',
    overlay: 'rgba(0, 0, 0, 0.84)',
  },
  light: {
    mode: 'light',
    bg: '#f4f6f9',
    fg: '#111827',
    muted: '#4b5563',
    card: '#ffffff',
    border: '#e5e7eb',
    placeholder: '#9ca3af',
    danger: '#dc2626',
    surfaceElevated: '#ffffff',
    glass: 'rgba(255, 255, 255, 0.95)',
    overlay: 'rgba(17, 24, 39, 0.45)',
  },
};

export function resolveTheme(mode: ThemeMode, paletteId: PaletteId): Theme {
  const surface = MODE_SURFACES[mode] ?? MODE_SURFACES.dark;
  const pal = COLOR_PALETTES.find((p) => p.id === paletteId) ?? COLOR_PALETTES[0]!;
  return {
    ...surface,
    accent: pal.accent,
    onAccent: pal.onAccent,
    accentSoft: pal.accentSoft,
    warning: pal.warning,
  };
}

export const theme: Theme = resolveTheme('dark', 'teal');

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
  paletteId: 'teal',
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
