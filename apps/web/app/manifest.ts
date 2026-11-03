import type { MetadataRoute } from 'next';
import { cookies } from 'next/headers';
import {
  dir,
  LOCALE_COOKIE,
  localeTag,
  resolveLocale,
  t,
} from '@jamiomusic/core';

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  return {
    name: t(locale, 'appName'),
    short_name: t(locale, 'appName'),
    description: t(locale, 'appDescription'),
    start_url: '/',
    display: 'standalone',
    background_color: '#0b0d10',
    theme_color: '#0b0d10',
    lang: localeTag(locale),
    dir: dir(locale),
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  };
}
