/**
 * React Native adapter — typed values for StyleSheet.
 *
 * PRESERVED: Expo 52 / React Native 0.76.5, native RTL (MainApplication.kt).
 * Native font scaling is respected — sizes are base logical px and are NOT
 * multiplied by PixelRatio.getFontScale() (that would double-scale).
 */
import { accentFor, accentPalettes, themes, type AccentPaletteName, type ThemeName } from './colors';
import { fontSize, fontWeight, radius, space, motionMs, zIndex } from './primitives';


/** Numeric spacing / radius / type values usable directly in StyleSheet. */
export const rn = {
  space,
  radius,
  fontSize,
  fontWeight,
  motionMs,
  zIndex,
};

/** Semantic colour set for a given theme + accent palette (no duplicated literals). */
export function rnColors(theme: ThemeName, palette: AccentPaletteName) {
  const t = themes[theme];
  const p = accentFor(theme, palette);
  const base = accentPalettes[palette]!;
  return {
    bg: t.bg,
    fg: t.fg,
    muted: t.muted,
    card: t.card,
    surfaceElevated: t.surfaceElevated,
    border: t.border,
    danger: t.danger,
    dangerFg: t.dangerFg,
    warning: t.warning,
    accent: p.accent,
    accentText: base.accentText[theme],
    onAccent: p.onAccent,
    accentSoft: p.accentSoft,
  };
}

/** Minimum interactive touch target (logical px) for mobile controls. */
export const TOUCH_TARGET = 48;
