'use client';

/**
 * Editorial genre cards shared by the home shelf and the archive filters.
 *
 * Each tile is a matte surface (never a saturated slab): the per-genre accent
 * comes from the canonical `accentPalettes` tokens, so dark / OLED / light all
 * stay on-palette and meet contrast. The card carries a small icon badge, a
 * soft corner glow and a large low-opacity watermark glyph.
 */
import Link from 'next/link';
import type { ComponentType, CSSProperties } from 'react';
import { accentFor, accentPalettes, type AccentPaletteName } from '@kanzhe/design-tokens';
import { useLocale } from '../i18n';
import {
  IconCheck,
  IconDisc,
  IconFlame,
  IconGlobe,
  IconHeadphones,
  IconHeart,
  IconInfinity,
  IconMic,
  IconMoon,
  IconMusic,
  IconParty,
  IconRadio,
  IconSparkles,
  IconStar,
  type IconProps,
} from './Icons';

export interface GenreItem {
  name: string;
  count?: number;
}

const GENRE_FA: Record<string, string> = {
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

const GENRE_STYLE: Record<string, { palette: AccentPaletteName; Icon: ComponentType<IconProps> }> = {
  pop: { palette: 'rose', Icon: IconSparkles },
  'hip-hop/rap': { palette: 'sunset', Icon: IconMic },
  rap: { palette: 'sunset', Icon: IconMic },
  'hip hop': { palette: 'sunset', Icon: IconMic },
  trap: { palette: 'sunset', Icon: IconMic },
  electronic: { palette: 'ocean', Icon: IconInfinity },
  house: { palette: 'ocean', Icon: IconRadio },
  dubstep: { palette: 'ocean', Icon: IconInfinity },
  dance: { palette: 'rose', Icon: IconSparkles },
  rock: { palette: 'crimson', Icon: IconFlame },
  metal: { palette: 'crimson', Icon: IconFlame },
  punk: { palette: 'crimson', Icon: IconFlame },
  alternative: { palette: 'crimson', Icon: IconFlame },
  classical: { palette: 'violet', Icon: IconMusic },
  soundtrack: { palette: 'violet', Icon: IconDisc },
  jazz: { palette: 'violet', Icon: IconMoon },
  traditional: { palette: 'emerald', Icon: IconGlobe },
  folk: { palette: 'teal', Icon: IconMusic },
  world: { palette: 'ocean', Icon: IconGlobe },
  indie: { palette: 'teal', Icon: IconStar },
  reggae: { palette: 'emerald', Icon: IconParty },
  blues: { palette: 'ocean', Icon: IconHeadphones },
  country: { palette: 'sunset', Icon: IconMusic },
  latin: { palette: 'rose', Icon: IconParty },
  ambient: { palette: 'teal', Icon: IconMoon },
  chill: { palette: 'teal', Icon: IconMoon },
  'lo-fi': { palette: 'violet', Icon: IconHeadphones },
  acoustic: { palette: 'sunset', Icon: IconMusic },
  'r&b/soul': { palette: 'rose', Icon: IconHeart },
};

const PALETTE_CYCLE: AccentPaletteName[] = ['teal', 'violet', 'sunset', 'rose', 'ocean', 'emerald', 'crimson'];

function tileVars(name: string, index: number): { Icon: ComponentType<IconProps>; vars: Record<string, string> } {
  const key = name.trim().toLowerCase();
  const style = GENRE_STYLE[key];
  const palette = style?.palette ?? PALETTE_CYCLE[Math.abs(index) % PALETTE_CYCLE.length]!;
  const p = accentPalettes[palette]!;
  const dark = accentFor('dark', palette);
  const light = accentFor('light', palette);
  return {
    Icon: style?.Icon ?? IconMusic,
    vars: {
      '--gt-a': dark.accent,
      '--gt-al': light.accent,
      '--gt-at': p.accentText.dark,
      '--gt-atl': p.accentText.light,
      '--gt-s': dark.accentSoft,
      '--gt-sl': light.accentSoft,
      '--gt-on': p.onAccent,
    },
  };
}

export function GenreTiles({
  items,
  active,
  onSelect,
  hrefFor,
  ariaLabel,
  max = 10,
}: {
  items: GenreItem[];
  active?: string | null;
  onSelect?: (name: string) => void;
  hrefFor?: (name: string) => string;
  ariaLabel?: string;
  max?: number;
}) {
  const { locale, t: tr, num } = useLocale();
  const list = items.filter((g) => g.name && g.name.trim().length > 0).slice(0, max);
  if (list.length === 0) return null;

  return (
    <div className="jm-genre-grid" role={onSelect ? 'group' : undefined} aria-label={ariaLabel}>
      {list.map((g, index) => {
        const key = g.name.trim().toLowerCase();
        const { Icon, vars } = tileVars(g.name, index);
        const label = locale === 'fa' ? (GENRE_FA[key] ?? g.name) : g.name;
        const vibe = (locale === 'fa' ? GENRE_VIBE_FA[key] : GENRE_VIBE_EN[key]) ?? '';
        const sub = g.count && g.count > 0 ? tr('trackCount', { n: num(g.count) }) : vibe;
        const isActive = active === g.name;
        const body = (
          <>
            <span className="jm-genre-glow" aria-hidden="true" />
            <Icon className="jm-genre-mark" size={64} strokeWidth={1.3} aria-hidden="true" />
            <span className="jm-genre-top">
              <span className="jm-genre-badge"><Icon size={18} /></span>
              {isActive && (
                <span className="jm-genre-check"><IconCheck size={12} strokeWidth={2.4} /></span>
              )}
            </span>
            <span className="jm-genre-meta">
              <span className="jm-genre-name">{label}</span>
              {sub ? <span className="jm-genre-sub">{sub}</span> : null}
            </span>
          </>
        );
        const style = vars as CSSProperties;

        if (onSelect) {
          return (
            <button
              key={g.name}
              type="button"
              className="jm-genre-card"
              style={style}
              data-active={isActive ? 'true' : undefined}
              aria-pressed={isActive}
              onClick={() => onSelect(g.name)}
            >
              {body}
            </button>
          );
        }
        const href = hrefFor ? hrefFor(g.name) : `/archive?genre=${encodeURIComponent(g.name)}`;
        return (
          <Link key={g.name} href={href} className="jm-genre-card" style={style}>
            {body}
          </Link>
        );
      })}
    </div>
  );
}
