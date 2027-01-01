/**
 * Design tokens for the Kanzhe mobile app.
 *
 * One place for type, rhythm and depth so a screen never invents its own scale.
 * Colours live in `theme.ts` (they change with mode + palette); everything here is
 * mode-independent geometry and typography.
 *
 * Type families are bundled Persian faces (default IRANSans since 0.9.50). The
 * selected family is loaded under the canonical names below (see src/ui/fonts.ts),
 * so every StyleSheet built with FONT renders the chosen face.
 */

import { Platform, StatusBar } from 'react-native';

// Registered family names used by the app; App.tsx maps the selected family to
// these keys at startup (see src/ui/fonts.ts).
import { CANONICAL_FONT_KEYS } from './fonts';

export const FONT = CANONICAL_FONT_KEYS;

/**
 * Persian needs more leading than Latin: the ascenders and the dots sit above the
 * x-height. 1.55 for body text is the floor where a two-line sentence still reads
 * as one block.
 */
export const LINE = {
  tight: 1.22,
  snug: 1.38,
  normal: 1.62,
} as const;

/** A 4pt rhythm; every layout gap is a multiple of it. */
export const SPACE = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  huge: 44,
} as const;

export const RADIUS = {
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 26,
  pill: 999,
} as const;

export interface TypeStyle {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  fontWeight?: '400' | '500' | '600' | '700' | '800';
  letterSpacing?: number;
}

/**
 * Type scale. Persian text never gets `letterSpacing` — it breaks the joins —
 * so nothing here sets one.
 */
export const TYPE = {
  /** App name, hero numbers. */
  display: { fontFamily: FONT.black, fontSize: 30, lineHeight: 30 * LINE.tight } as TypeStyle,
  /** Screen title. */
  title: { fontFamily: FONT.bold, fontSize: 24, lineHeight: 24 * LINE.tight } as TypeStyle,
  /** Section header. */
  heading: { fontFamily: FONT.bold, fontSize: 17, lineHeight: 17 * LINE.snug } as TypeStyle,
  /** Card title, list row. */
  bodyStrong: { fontFamily: FONT.semi, fontSize: 15, lineHeight: 15 * LINE.snug } as TypeStyle,
  body: { fontFamily: FONT.regular, fontSize: 14, lineHeight: 14 * LINE.normal } as TypeStyle,
  /** Secondary line under a title. */
  caption: { fontFamily: FONT.regular, fontSize: 12.5, lineHeight: 12.5 * LINE.snug } as TypeStyle,
  /** Chips, badges, timestamps. */
  micro: { fontFamily: FONT.medium, fontSize: 11, lineHeight: 11 * LINE.snug } as TypeStyle,
  /** Equal-width digits for timers and counters. */
  mono: { fontFamily: FONT.medium, fontSize: 12, lineHeight: 12 * LINE.snug } as TypeStyle,
};

/** Depth. Android reads elevation; iOS reads the shadow pair. */
export const ELEVATION = {
  none: {},
  raised: {
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  floating: {
    shadowColor: '#000',
    shadowOpacity: 0.34,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 14 },
    elevation: 14,
  },
} as const;

/** Interaction timings — short enough to feel immediate, long enough to read. */
export const MOTION = {
  press: 110,
  fade: 180,
  sheet: 260,
} as const;

/** Horizontal page padding used by every screen. */
export const GUTTER = SPACE.lg;

/**
 * Apply a token set to a Text style. Lives here (not in the component barrel) so a
 * screen can import the design tokens without pulling in every primitive — the
 * detail sheet imported it from the barrel, got `undefined`, and crashed the app.
 */
export const typeStyle = (style: TypeStyle) => ({
  fontFamily: style.fontFamily,
  fontSize: style.fontSize,
  lineHeight: style.lineHeight,
});

/** Top padding that clears Android status bars and iOS notches without native safe-area deps. */
export function safeTopInset(extra = 8): number {
  return Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) + extra : 48 + extra;
}

/** Bottom padding that clears Android gesture bars and iOS home indicators. */
export function safeBottomInset(extra = 0): number {
  return (Platform.OS === 'android' ? 10 : 20) + extra;
}
