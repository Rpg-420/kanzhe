/**
 * Canonical colour tokens for the Kanzhe shell (the matte, music-first design).
 * apps/web/app/globals.css mirrors these values; scripts/tokens-check.mjs
 * compares the two so they can never drift apart again.
 *
 * Every palette carries its own on-accent label so the fill and the label
 * always travel together, and a light-theme text/tint pair so accent-as-text
 * stays AA on the near-white paper surface.
 */

export interface KanzhePalette {
  /** Accent fill / large icon colour. */
  accent: string;
  /** Accent used as normal-size text on the dark matte surface. */
  accentText: string;
  /** Text/icon colour on top of an accent fill (AA >= 4.5:1). */
  onAccent: string;
  /** Low-alpha tint for borders and backgrounds. */
  accentSoft: string;
  /** Light-theme accent-as-text variant. */
  lightAccentText: string;
  /** Light-theme tint variant. */
  lightAccentSoft: string;
}

export const kanzheThemes = {
  dark: {
    bg: '#0a0a0a',
    surfaceElevated: '#141414',
    card: '#1a1a1a',
    cardHover: '#242424',
    fg: '#f2f2f0',
    fgSecondary: '#c4c4bf',
    muted: '#8e8e88',
    border: 'rgba(255, 255, 255, 0.08)',
    borderStrong: 'rgba(255, 255, 255, 0.14)',
    playBg: '#f2f2f0',
    playFg: '#0f0f0f',
    danger: '#c93838',
    dangerFg: '#f28b8b',
    warning: '#c8923c',
    shadowLg: '0 16px 40px rgba(0, 0, 0, 0.55)',
    shadowCard: '0 10px 30px rgba(0, 0, 0, 0.36)',
  },
  oled: {
    bg: '#000000',
    surfaceElevated: '#0c0c0c',
    card: '#141414',
    cardHover: '#1f1f1f',
    fg: '#f2f4f8',
    muted: '#9aa3ad',
    border: 'rgba(255, 255, 255, 0.07)',
    borderStrong: 'rgba(255, 255, 255, 0.12)',
    danger: '#b4232b',
    dangerFg: '#ff8b8b',
    warning: '#e8a33d',
    shadowCard: '0 10px 30px rgba(0, 0, 0, 0.6)',
  },
  light: {
    bg: '#f2f1ed',
    surfaceElevated: '#faf9f6',
    card: '#eeede8',
    cardHover: '#e4e2db',
    fg: '#171715',
    fgSecondary: '#3d3d39',
    muted: '#696962',
    border: 'rgba(23, 23, 21, 0.09)',
    borderStrong: 'rgba(23, 23, 21, 0.16)',
    playBg: '#171715',
    playFg: '#faf9f6',
    danger: '#c62828',
    dangerFg: '#b71c1c',
    warning: '#9a5800',
    shadowLg: '0 12px 32px rgba(0, 0, 0, 0.12)',
    shadowCard: '0 12px 28px rgba(50, 36, 28, 0.14)',
  },
} as const;

export type KanzheThemeName = keyof typeof kanzheThemes;

export const kanzhePalettes = {
  crimson: {
    accent: '#d33646',
    accentText: '#f07884',
    onAccent: '#ffffff',
    accentSoft: 'rgba(217, 60, 76, 0.14)',
    lightAccentText: '#ad2433',
    lightAccentSoft: 'rgba(173, 36, 51, 0.1)',
  },
  amber: {
    accent: '#c98a32',
    accentText: '#e4b56a',
    onAccent: '#1a1204',
    accentSoft: 'rgba(201, 138, 50, 0.14)',
    lightAccentText: '#8f5e16',
    lightAccentSoft: 'rgba(143, 94, 22, 0.11)',
  },
  forest: {
    accent: '#2fa366',
    accentText: '#6cd09a',
    onAccent: '#062112',
    accentSoft: 'rgba(47, 163, 102, 0.14)',
    lightAccentText: '#1b7545',
    lightAccentSoft: 'rgba(27, 117, 69, 0.1)',
  },
  cobalt: {
    accent: '#426fa9',
    accentText: '#87aee0',
    onAccent: '#ffffff',
    accentSoft: 'rgba(74, 122, 184, 0.15)',
    lightAccentText: '#2d588f',
    lightAccentSoft: 'rgba(45, 88, 143, 0.1)',
  },
  plum: {
    accent: '#9a5b7f',
    accentText: '#d19bb9',
    onAccent: '#ffffff',
    accentSoft: 'rgba(154, 91, 127, 0.16)',
    lightAccentText: '#733c5b',
    lightAccentSoft: 'rgba(115, 60, 91, 0.1)',
  },
  sand: {
    accent: '#b38867',
    accentText: '#d8b79d',
    onAccent: '#1b120b',
    accentSoft: 'rgba(179, 136, 103, 0.15)',
    lightAccentText: '#785438',
    lightAccentSoft: 'rgba(120, 84, 56, 0.11)',
  },
} satisfies Record<string, KanzhePalette>;

export type KanzhePaletteName = keyof typeof kanzhePalettes;

export const kanzhePaletteNames = Object.keys(kanzhePalettes) as KanzhePaletteName[];

/** Legacy 5.x palette ids resolve to the matte palette that replaced them. */
export const legacyPaletteMap: Record<string, KanzhePaletteName> = {
  teal: 'crimson',
  rose: 'crimson',
  sunset: 'amber',
  emerald: 'forest',
  ocean: 'cobalt',
  violet: 'plum',
};
