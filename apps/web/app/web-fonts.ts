/**
 * Web font registry and persistence.
 *
 * The chosen family lives in localStorage (jm_web_font) and is mirrored to
 * html[data-font]; layout.tsx applies it with an inline script before the
 * first paint so a reload never flashes the wrong face.
 */

export type WebFontId = 'iransans' | 'iranyekan' | 'vazirmatn' | 'sahel' | 'shabnam' | 'estedad' | 'gandom';

export interface WebFontOption {
  id: WebFontId;
  fa: string;
  en: string;
}

export const WEB_FONT_STORAGE_KEY = 'jm_web_font';
export const DEFAULT_WEB_FONT: WebFontId = 'iransans';

export const WEB_FONT_OPTIONS: WebFontOption[] = [
  { id: 'iransans', fa: 'ایران‌سنس', en: 'IRANSans' },
  { id: 'iranyekan', fa: 'ایران‌یکان', en: 'IRANYekan' },
  { id: 'vazirmatn', fa: 'وزیرمتن', en: 'Vazirmatn' },
  { id: 'sahel', fa: 'ساحل', en: 'Sahel' },
  { id: 'shabnam', fa: 'شبنم', en: 'Shabnam' },
  { id: 'estedad', fa: 'استعداد', en: 'Estedad' },
  { id: 'gandom', fa: 'گندم', en: 'Gandom' },
];

export function isWebFontId(value: unknown): value is WebFontId {
  return typeof value === 'string' && WEB_FONT_OPTIONS.some((f) => f.id === value);
}

export function webFontOption(id: WebFontId): WebFontOption {
  return WEB_FONT_OPTIONS.find((f) => f.id === id) ?? WEB_FONT_OPTIONS[0];
}

export function resolveWebFont(raw: string | null | undefined): WebFontId {
  return isWebFontId(raw) ? raw : DEFAULT_WEB_FONT;
}
