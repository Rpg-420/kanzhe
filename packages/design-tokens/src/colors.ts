/**
 * Canonical colour definitions — defined ONCE here.
 * Both the web adapter (CSS custom properties) and the React Native adapter
 * reference these values; neither redeclares a colour literal.
 *
 * Accessibility: every palette exposes accent / accentText / onAccent / accentSoft.
 * `onAccent` is chosen so a normal-size label on the accent fill meets WCAG 2.2 AA (>= 4.5:1).
 */

export interface AccentPalette {
  /** Accent fill / large icon colour. */
  accent: string;
  /** Accent used as normal-size TEXT on the page background (per-theme variant). */
  accentText: { dark: string; oled: string; light: string };
  /** Text/icon colour placed ON TOP of an accent fill (AA >= 4.5:1). */
  onAccent: string;
  /** Low-alpha tint for borders / backgrounds. */
  accentSoft: string;
  /**
   * Optional darker accent fill used on the LIGHT theme. On light, some accents
   * (teal, emerald) are too pale against a white/near-white surface, so the web
   * swaps in a darker fill. When omitted, the light theme reuses `accent`.
   * This is a FILL / large-icon colour only — accent-as-text uses `accentText`.
   */
  lightAccent?: string;
  /** Optional light-theme variant of `accentSoft`. */
  lightAccentSoft?: string;
}

/** Signature teal — the Jamio default accent. */
export const brand = {
  teal: '#1db9a3',
  onTeal: '#04211d',
};

/** Page background / foreground per theme. */
export const themes = {
  dark: {
    bg: '#0b0d10',
    fg: '#f2f4f8',
    muted: '#aeb7c2',
    card: '#14171c',
    surfaceElevated: '#181c23',
    border: '#23282f',
    danger: '#b4232b',
    dangerFg: '#ff8b8b',
    warning: '#e8a33d',
  },
  oled: {
    bg: '#000000',
    fg: '#f2f4f8',
    muted: '#9aa3ad',
    card: '#080808',
    surfaceElevated: '#0f1115',
    border: '#1a1a1a',
    danger: '#b4232b',
    dangerFg: '#ff8b8b',
    warning: '#e8a33d',
  },
  light: {
    bg: '#f4f6f9',
    fg: '#11161d',
    muted: '#5a6573',
    card: '#ffffff',
    surfaceElevated: '#ffffff',
    border: '#dde2e9',
    danger: '#c62828',
    dangerFg: '#b71c1c',
    warning: '#b26a00',
  },
} as const;

export type ThemeName = keyof typeof themes;

/**
 * Six accent palettes.
 *
 * `accentText` gives a per-theme text-safe variant of the accent. On dark/OLED the
 * base accent already passes AA as text; on light it does not, so a darker variant
 * is required (measured, see docs/REDESIGN-PHASE4-IMPLEMENTATION.md).
 */
export const accentPalettes: Record<string, AccentPalette> = {
  teal: {
    accent: '#1db9a3',
    // light was #0d9488 (3.46:1 — FAILED AA as text); #0f766e is 5.06:1 — AA.
    accentText: { dark: '#1db9a3', oled: '#1db9a3', light: '#0f766e' },
    onAccent: '#04211d',   // 6.87:1 on teal — AA
    accentSoft: 'rgba(29, 185, 163, 0.14)',
    // Light theme needs a darker fill to read against a near-white surface.
    lightAccent: '#0d9488',
    lightAccentSoft: 'rgba(13, 148, 136, 0.12)',
  },
  violet: {
    accent: '#8b5cf6',
    accentText: { dark: '#8b5cf6', oled: '#8b5cf6', light: '#6d3fe0' },
    onAccent: '#0f0720',   // deep violet-black 4.63:1 — AA (white was 4.23, large-only)
    accentSoft: 'rgba(139, 92, 246, 0.16)',
  },
  sunset: {
    accent: '#f97316',
    accentText: { dark: '#f97316', oled: '#f97316', light: '#b4530c' },
    onAccent: '#04211d',   // white failed AA (2.80); dark label = 6.04:1 — AA
    accentSoft: 'rgba(249, 115, 22, 0.16)',
  },
  rose: {
    accent: '#ec4899',
    accentText: { dark: '#ec4899', oled: '#ec4899', light: '#b3245f' },
    onAccent: '#04211d',   // white was 3.53; dark label = 4.80:1 — AA
    accentSoft: 'rgba(236, 72, 153, 0.15)',
  },
  ocean: {
    accent: '#3b82f6',
    accentText: { dark: '#3b82f6', oled: '#3b82f6', light: '#1d4ed8' },
    onAccent: '#04211d',   // white was 3.68; dark label = 4.60:1 — AA
    accentSoft: 'rgba(59, 130, 246, 0.15)',
  },
  emerald: {
    accent: '#10b981',
    accentText: { dark: '#10b981', oled: '#10b981', light: '#047857' },
    onAccent: '#032219',   // passes AA
    accentSoft: 'rgba(16, 185, 129, 0.15)',
    lightAccent: '#059669',                    // darker fill for light
    lightAccentSoft: 'rgba(5, 150, 105, 0.12)',
  },
};

/** Resolve the accent fill + tint for a theme, applying the light variant when present. */
/**
 * Resolve the accent fill + tint for a theme, applying the light variant when
 * present. Single source for the web light-theme `--accent` / `--accent-soft`.
 *
 * NOTE: `--on-accent` is intentionally NOT resolved here. On the web, light
 * `--on-accent` is a THEME-level value (#ffffff): the light accent fills are pale
 * and a light label on them is the AA-measured choice, whereas dark/OLED use the
 * per-palette `onAccent` (a dark label, e.g. #04211d = 6.87:1 on teal). Light
 * on-accent therefore stays theme-level in globals.css.
 */
export function accentFor(theme: ThemeName, palette: AccentPaletteName): { accent: string; accentSoft: string } {
  const p = accentPalettes[palette];
  return {
    accent: theme === 'light' && p.lightAccent ? p.lightAccent : p.accent,
    accentSoft: theme === 'light' && p.lightAccentSoft ? p.lightAccentSoft : p.accentSoft,
  };
}

export const accentPaletteNames = Object.keys(accentPalettes) as Array<keyof typeof accentPalettes>;

export type AccentPaletteName = keyof typeof accentPalettes;
