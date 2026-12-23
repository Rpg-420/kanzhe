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
    // PWA share target: share a link/title from another app -> song request page.
    share_target: {
      action: '/requests',
      method: 'GET',
      enctype: 'application/x-www-form-urlencoded',
      params: { title: 'title', text: 'text', url: 'url' },
    } as unknown as NonNullable<MetadataRoute.Manifest['share_target']>,
    lang: localeTag(locale),
    dir: dir(locale),
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      // Real PNGs under public/ — generated from the theme colours with the
      // mark inside the 80% safe circle. Next's manifest type allows one
      // purpose per entry, so each size is listed twice: `any` and `maskable`.
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
