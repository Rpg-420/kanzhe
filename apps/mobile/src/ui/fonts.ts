/**
 * Mobile font registry.
 *
 * The selected family is loaded at startup under canonical family keys
 * (Kanzhe-Regular, Kanzhe-Medium, Kanzhe-SemiBold, Kanzhe-Bold, Kanzhe-Black).
 * Every StyleSheet in the app references those keys through FONT in
 * tokens.ts, so the chosen typeface renders everywhere after a restart without
 * duplicating style sheets. No other family is loaded at runtime: loading
 * several faces at once crashed Android 11 inside HarfBuzz, so Settings only
 * lists family names and switches after the next launch.
 */
export type FontId = 'iransans' | 'iranyekan' | 'vazirmatn' | 'sahel' | 'shabnam' | 'estedad' | 'gandom';

export type FontWeightKey = 'regular' | 'medium' | 'semi' | 'bold' | 'black';

/** Canonical family names used by FONT in tokens.ts. */
export const CANONICAL_FONT_KEYS: Record<FontWeightKey, string> = {
  regular: 'Kanzhe-Regular',
  medium: 'Kanzhe-Medium',
  semi: 'Kanzhe-SemiBold',
  bold: 'Kanzhe-Bold',
  black: 'Kanzhe-Black',
};

export const DEFAULT_FONT_ID: FontId = 'iransans';

export const FONT_IDS: FontId[] = ['iransans', 'iranyekan', 'vazirmatn', 'sahel', 'shabnam', 'estedad', 'gandom'];

export interface MobileFontFamily {
  id: FontId;
  fa: string;
  en: string;
  /** True when the family has no dedicated SemiBold/Black face and reuses another weight. */
  mappedWeights?: string;
}

export const FONT_FAMILIES: Record<FontId, MobileFontFamily> = {
  iransans: { id: 'iransans', fa: 'ایران‌سنس', en: 'IRANSans', mappedWeights: 'semi→Bold' },
  iranyekan: { id: 'iranyekan', fa: 'ایران‌یکان', en: 'IRANYekan', mappedWeights: 'medium→Regular, semi/black→Bold' },
  vazirmatn: { id: 'vazirmatn', fa: 'وزیرمتن', en: 'Vazirmatn' },
  sahel: { id: 'sahel', fa: 'ساحل', en: 'Sahel', mappedWeights: 'medium→Regular' },
  shabnam: { id: 'shabnam', fa: 'شبنم', en: 'Shabnam', mappedWeights: 'semi/black→Bold' },
  estedad: { id: 'estedad', fa: 'استعداد', en: 'Estedad' },
  gandom: { id: 'gandom', fa: 'گندم', en: 'Gandom', mappedWeights: 'single weight' },
};

export function isFontId(value: unknown): value is FontId {
  return typeof value === 'string' && (FONT_IDS as string[]).includes(value);
}

// Metro resolves assets statically, so every face is a literal require here.
/* eslint-disable @typescript-eslint/no-require-imports */
export const FONT_ASSETS: Record<FontId, Record<FontWeightKey, number>> = {
  iransans: {
    regular: require('../../assets/fonts/iransans/IRANSansMobile-Regular.ttf'),
    medium: require('../../assets/fonts/iransans/IRANSansMobile-Medium.ttf'),
    semi: require('../../assets/fonts/iransans/IRANSansMobile-Bold.ttf'),
    bold: require('../../assets/fonts/iransans/IRANSansMobile-Bold.ttf'),
    black: require('../../assets/fonts/iransans/IRANSansMobile-Black.ttf'),
  },
  iranyekan: {
    regular: require('../../assets/fonts/iranyekan/IRANYekanMobile-Regular.ttf'),
    medium: require('../../assets/fonts/iranyekan/IRANYekanMobile-Regular.ttf'),
    semi: require('../../assets/fonts/iranyekan/IRANYekanMobile-Bold.ttf'),
    bold: require('../../assets/fonts/iranyekan/IRANYekanMobile-Bold.ttf'),
    black: require('../../assets/fonts/iranyekan/IRANYekanMobile-Bold.ttf'),
  },
  vazirmatn: {
    regular: require('../../assets/fonts/vazirmatn/Vazirmatn-Regular.ttf'),
    medium: require('../../assets/fonts/vazirmatn/Vazirmatn-Medium.ttf'),
    semi: require('../../assets/fonts/vazirmatn/Vazirmatn-SemiBold.ttf'),
    bold: require('../../assets/fonts/vazirmatn/Vazirmatn-Bold.ttf'),
    black: require('../../assets/fonts/vazirmatn/Vazirmatn-ExtraBold.ttf'),
  },
  sahel: {
    regular: require('../../assets/fonts/sahel/Sahel-Regular.ttf'),
    medium: require('../../assets/fonts/sahel/Sahel-Regular.ttf'),
    semi: require('../../assets/fonts/sahel/Sahel-SemiBold.ttf'),
    bold: require('../../assets/fonts/sahel/Sahel-Bold.ttf'),
    black: require('../../assets/fonts/sahel/Sahel-Black.ttf'),
  },
  shabnam: {
    regular: require('../../assets/fonts/shabnam/Shabnam-Regular.ttf'),
    medium: require('../../assets/fonts/shabnam/Shabnam-Medium.ttf'),
    semi: require('../../assets/fonts/shabnam/Shabnam-Bold.ttf'),
    bold: require('../../assets/fonts/shabnam/Shabnam-Bold.ttf'),
    black: require('../../assets/fonts/shabnam/Shabnam-Bold.ttf'),
  },
  estedad: {
    regular: require('../../assets/fonts/estedad/Estedad-Regular.ttf'),
    medium: require('../../assets/fonts/estedad/Estedad-Medium.ttf'),
    semi: require('../../assets/fonts/estedad/Estedad-SemiBold.ttf'),
    bold: require('../../assets/fonts/estedad/Estedad-Bold.ttf'),
    black: require('../../assets/fonts/estedad/Estedad-Black.ttf'),
  },
  gandom: {
    regular: require('../../assets/fonts/gandom/Gandom-Regular.ttf'),
    medium: require('../../assets/fonts/gandom/Gandom-Regular.ttf'),
    semi: require('../../assets/fonts/gandom/Gandom-Regular.ttf'),
    bold: require('../../assets/fonts/gandom/Gandom-Regular.ttf'),
    black: require('../../assets/fonts/gandom/Gandom-Regular.ttf'),
  },
};
/* eslint-enable @typescript-eslint/no-require-imports */

/** Font map for the selected family, keyed by the canonical family names. */
export function fontAssetMap(id: FontId): Record<string, number> {
  const assets = FONT_ASSETS[isFontId(id) ? id : DEFAULT_FONT_ID];
  return {
    [CANONICAL_FONT_KEYS.regular]: assets.regular,
    [CANONICAL_FONT_KEYS.medium]: assets.medium,
    [CANONICAL_FONT_KEYS.semi]: assets.semi,
    [CANONICAL_FONT_KEYS.bold]: assets.bold,
    [CANONICAL_FONT_KEYS.black]: assets.black,
  };
}