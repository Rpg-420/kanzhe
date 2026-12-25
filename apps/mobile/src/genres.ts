/**
 * Genre presentation catalogue shared by mobile screens.
 *
 * Every genre maps to one of the canonical accent palettes plus an Ionicons
 * glyph, so a tile never invents a raw hex colour: the accent/soft/text values
 * come from `@kanzhe/design-tokens` and follow dark / OLED / light themes.
 */
import { accentFor, accentPalettes, type AccentPaletteName } from '@kanzhe/design-tokens';
import type { ComponentProps } from 'react';
import type { Ionicons } from './ui/Icon';

type IonName = ComponentProps<typeof Ionicons>['name'];
export type GenreThemeMode = 'dark' | 'oled' | 'light';

export const GENRE_FA: Record<string, string> = {
  pop: 'پاپ',
  'hip-hop/rap': 'رپ و هیپ‌هاپ',
  rap: 'رپ',
  'hip hop': 'هیپ‌هاپ',
  electronic: 'الکترونیک',
  house: 'هاوس',
  trap: 'ترپ',
  dubstep: 'دابستپ',
  rock: 'راک',
  'r&b/soul': 'آر‌اند‌بی',
  classical: 'کلاسیک',
  jazz: 'جَز',
  folk: 'فولک',
  traditional: 'سنتی',
  world: 'جهانی',
  soundtrack: 'موسیقی متن',
  alternative: 'آلترناتیو',
  indie: 'ایندی',
  metal: 'متال',
  reggae: 'رگه',
  blues: 'بلوز',
  country: 'کانتری',
  latin: 'لاتین',
  punk: 'پانک',
  ambient: 'امبینت',
  chill: 'چیل',
  'lo-fi': 'لو‌فای',
  acoustic: 'آکوستیک',
  dance: 'دنس',
};

const GENRE_VIBE_FA: Record<string, string> = {
  pop: 'شاد و پرانرژی',
  'hip-hop/rap': 'ضربی و صریح',
  rap: 'ضربی و صریح',
  'hip hop': 'ضربی و صریح',
  electronic: 'پرشور و آینده‌نگر',
  house: 'چهارضربی و پرانرژی',
  trap: 'تاریک و ضربی',
  dubstep: 'لرزان و سنگین',
  rock: 'خام و پرقدرت',
  'r&b/soul': 'نرم و دلنشین',
  classical: 'آرام و باشکوه',
  jazz: 'گرم و بداهه',
  folk: 'ساده و روایی',
  traditional: 'اصیل و خاطره‌انگیز',
  world: 'رنگارنگ و دوردست',
  soundtrack: 'حماسی و سینمایی',
  alternative: 'متفاوت و جسور',
  indie: 'خودجوش و صمیمی',
  metal: 'سنگین و پرقدرت',
  reggae: 'آفتابی و ریتمیک',
  blues: 'گرم و جان‌سوز',
  country: 'ساده و گرم',
  latin: 'آتشین و رقصان',
  punk: 'بی‌پروا و تند',
  ambient: 'بی‌وزن و آرام',
  chill: 'ملایم و آرام',
  'lo-fi': 'خواب‌آلود و گرم',
  acoustic: 'خالص و نزدیک',
  dance: 'زنده و رقصان',
};

const GENRE_VIBE_EN: Record<string, string> = {
  pop: 'Bright and upbeat',
  'hip-hop/rap': 'Rhythmic and direct',
  rap: 'Rhythmic and direct',
  'hip hop': 'Rhythmic and direct',
  electronic: 'Driving and futuristic',
  house: 'Four-on-the-floor energy',
  trap: 'Dark and punchy',
  dubstep: 'Wobbly and heavy',
  rock: 'Raw and loud',
  'r&b/soul': 'Smooth and soulful',
  classical: 'Calm and grand',
  jazz: 'Warm and improvised',
  folk: 'Plain and storytelling',
  traditional: 'Rooted and nostalgic',
  world: 'Colorful and faraway',
  soundtrack: 'Cinematic and epic',
  alternative: 'Different and bold',
  indie: 'Handmade and intimate',
  metal: 'Heavy and powerful',
  reggae: 'Sunny and rhythmic',
  blues: 'Warm and soulful',
  country: 'Open and simple',
  latin: 'Fiery and danceable',
  punk: 'Fast and fearless',
  ambient: 'Weightless and calm',
  chill: 'Soft and easy',
  'lo-fi': 'Hazy and warm',
  acoustic: 'Pure and close',
  dance: 'Alive and moving',
};

const GENRE_STYLES: Record<string, { palette: AccentPaletteName; icon: IonName }> = {
  pop: { palette: 'rose', icon: 'sparkles-outline' },
  'hip-hop/rap': { palette: 'sunset', icon: 'mic-outline' },
  rap: { palette: 'sunset', icon: 'mic-outline' },
  'hip hop': { palette: 'sunset', icon: 'mic-outline' },
  trap: { palette: 'sunset', icon: 'mic-outline' },
  electronic: { palette: 'ocean', icon: 'pulse-outline' },
  house: { palette: 'ocean', icon: 'radio-outline' },
  dubstep: { palette: 'ocean', icon: 'pulse-outline' },
  dance: { palette: 'rose', icon: 'pulse-outline' },
  rock: { palette: 'crimson', icon: 'flash-outline' },
  metal: { palette: 'crimson', icon: 'flame-outline' },
  punk: { palette: 'crimson', icon: 'flash-outline' },
  alternative: { palette: 'crimson', icon: 'flame-outline' },
  classical: { palette: 'violet', icon: 'musical-note-outline' },
  soundtrack: { palette: 'violet', icon: 'disc-outline' },
  jazz: { palette: 'violet', icon: 'moon-outline' },
  traditional: { palette: 'emerald', icon: 'earth-outline' },
  folk: { palette: 'teal', icon: 'leaf-outline' },
  world: { palette: 'ocean', icon: 'earth-outline' },
  indie: { palette: 'teal', icon: 'star-outline' },
  reggae: { palette: 'emerald', icon: 'sunny-outline' },
  blues: { palette: 'ocean', icon: 'water-outline' },
  country: { palette: 'sunset', icon: 'sunny-outline' },
  latin: { palette: 'rose', icon: 'bonfire-outline' },
  ambient: { palette: 'teal', icon: 'cloud-outline' },
  chill: { palette: 'teal', icon: 'moon-outline' },
  'lo-fi': { palette: 'violet', icon: 'headset-outline' },
  acoustic: { palette: 'sunset', icon: 'musical-notes-outline' },
  'r&b/soul': { palette: 'rose', icon: 'heart-outline' },
};

const PALETTE_CYCLE: AccentPaletteName[] = ['teal', 'violet', 'sunset', 'rose', 'ocean', 'emerald', 'crimson'];

export interface GenreVisual {
  icon: IonName;
  accent: string;
  accentText: string;
  accentSoft: string;
  onAccent: string;
}

/** Resolve a genre's glyph + theme-aware accent tokens. Unknown genres cycle
 *  through the canonical palettes by index so adjacent tiles never repeat. */
export function genreVisual(genre: string, index: number, mode: GenreThemeMode): GenreVisual {
  const key = genre.trim().toLowerCase();
  const style = GENRE_STYLES[key];
  const palette = style?.palette ?? PALETTE_CYCLE[Math.abs(index) % PALETTE_CYCLE.length]!;
  const p = accentPalettes[palette]!;
  const resolved = accentFor(mode, palette);
  return {
    icon: style?.icon ?? 'musical-notes-outline',
    accent: resolved.accent,
    accentText: p.accentText[mode] ?? resolved.accent,
    accentSoft: resolved.accentSoft,
    onAccent: resolved.onAccent,
  };
}

export const genreLabel = (genre: string, lang: string): string =>
  lang === 'fa' ? (GENRE_FA[genre.trim().toLowerCase()] ?? genre) : genre;

export const genreVibe = (genre: string, lang: string): string => {
  const key = genre.trim().toLowerCase();
  return (lang === 'fa' ? GENRE_VIBE_FA[key] : GENRE_VIBE_EN[key]) ?? '';
};
