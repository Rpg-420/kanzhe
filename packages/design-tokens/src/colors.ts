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

/** Signature teal — the Kanzhe default accent. */
export const brand = {
  teal: '#1db9a3',
  onTeal: '#04211d',
};

/** Page background / foreground per theme. */
export const themes = {
  dark: {
    // Model A «هم‌نشین وب» palette — matte charcoal with an off-white ink.
    bg: '#0b0b0e',
    fg: '#f4f3f0',
    muted: '#8f95a0',
    card: '#141418',
    surfaceElevated: '#1b1b21',
    border: 'rgba(255, 255, 255, 0.075)',
    danger: '#b4232b',
    dangerFg: '#ff8f8f',
    warning: '#e8a33d',
  },
  oled: {
    bg: '#000000',
    fg: '#f4f3f0',
    muted: '#9aa3ad',
    card: '#0b0b0d',
    surfaceElevated: '#131316',
    border: 'rgba(255, 255, 255, 0.09)',
    danger: '#b4232b',
    dangerFg: '#ff8f8f',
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
    warning: '#a35f00',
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
  crimson: {
    accent: '#e11d48',
    // `#ff7c97` is the prototype's accent-as-text token on dark; `#be123c` on light.
    accentText: { dark: '#ff7c97', oled: '#ff7c97', light: '#be123c' },
    onAccent: '#ffffff',   // measured 4.70:1 on #e11d48 — AA for normal text
    accentSoft: 'rgba(225, 29, 72, 0.15)',
    lightAccent: '#be123c',
    lightAccentSoft: 'rgba(190, 18, 60, 0.12)',
  },
  teal: {
    accent: '#1db9a3',
    // light was #0d9488 (3.46:1 — FAILED AA as text); #0f766e is 5.06:1 — AA.
    accentText: { dark: '#1db9a3', oled: '#1db9a3', light: '#0f766e' },
    onAccent: '#04211d',   // 6.87:1 on teal — AA (also 4.52:1 on the light fill)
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
    onAccent: '#01110d',   // white on the dark fill was 3.77; dark label = 6.9:1 — AA (5.13:1 on light fill)
    accentSoft: 'rgba(16, 185, 129, 0.15)',
    lightAccent: '#059669',                    // darker fill for light
    lightAccentSoft: 'rgba(5, 150, 105, 0.12)',
  },
};

/** Resolve the accent fill + tint for a theme, applying the light variant when present. */
/**
 * Resolve the accent fill + tint + label for a theme. `onAccent` is the
 * per-palette dark label in every theme: white on any accent fill was below
 * WCAG AA as normal-size text (measured 2.8–4.2:1), so the light theme keeps
 * the dark label too (teal 4.52:1, emerald 5.13:1 on the darker light fills).
 */
export function accentFor(theme: ThemeName, palette: AccentPaletteName): { accent: string; accentSoft: string; onAccent: string } {
  const p = accentPalettes[palette];
  return {
    accent: theme === 'light' && p.lightAccent ? p.lightAccent : p.accent,
    accentSoft: theme === 'light' && p.lightAccentSoft ? p.lightAccentSoft : p.accentSoft,
    onAccent: p.onAccent,
  };
}

/**
 * Per-track ambient stage colours (the glow behind the player, never the
 * action accent). Picked deterministically from the track identity.
 */
export const ambientColors = [
  '#e11d48',
  '#4f46e5',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#a855f7',
] as const;

export const accentPaletteNames = Object.keys(accentPalettes) as Array<keyof typeof accentPalettes>;

export type AccentPaletteName = keyof typeof accentPalettes;
