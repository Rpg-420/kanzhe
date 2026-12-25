/**
 * Radio Kanzhe — canonical platform-neutral design tokens.
 *
 * Single source of truth consumed by:
 *   • the web adapter (derives CSS custom properties in globals.css)
 *   • the React Native adapter (typed StyleSheet values)
 *
 * RULES (see docs/REDESIGN-PHASE3-DESIGN-SYSTEM.md §5):
 *   • values are platform-neutral NUMBERS — no "px", no "clamp()", no CSS strings;
 *   • colours are defined ONCE here and referenced by both adapters;
 *   • fluid/viewport typography lives ONLY in the web adapter.
 */

/** 4pt base spacing scale. */
export const space = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  7: 32,
  8: 40,
  9: 48,
  10: 64,
} as const;

/** Corner radius scale (logical pixels). */
export const radius = {
  sm: 8,
  md: 12,
  card: 14,
  lg: 16,
  xl: 20,
  xxl: 24,
  hero: 32,
  pill: 999,
} as const;

/** Numeric font weights (Vazirmatn variable). */
export const fontWeight = {
  regular: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
  extrabold: 800,
  black: 900,
} as const;

/** Numeric base font sizes (logical px). Native font scaling is applied by the OS. */
export const fontSize = {
  hero: 56,
  h1: 32,
  h2: 21,
  h3: 17,
  body: 14.5,
  track: 14.5,
  meta: 12.5,
  nav: 13,
  button: 13.5,
  caption: 11,
} as const;

/** Motion durations in milliseconds. */
export const motionMs = {
  fast: 150,
  base: 220,
  slow: 600,
} as const;

/** Layering / z-index. */
export const zIndex = {
  ambient: -2,
  base: 0,
  sidebar: 30,
  topbar: 40,
  dock: 40,
  modal: 50,
  toast: 60,
} as const;
