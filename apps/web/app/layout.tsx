import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { Vazirmatn } from 'next/font/google';
import {
  dir,
  LOCALE_COOKIE,
  localeTag,
  resolveLocale,
  t,
  type Locale,
} from '@jamiomusic/core';
import { LocaleProvider, SkipLink } from './i18n';
import { PlayerProvider } from './player';
import { PlayerDock } from './player-dock';
import { CommandPalette } from './command-palette';
import './globals.css';

const vazir = Vazirmatn({ subsets: ['arabic', 'latin'], variable: '--font-vazir' });

/** The visitor's locale, known before the first paint because it is a cookie. */
async function activeLocale(): Promise<Locale> {
  return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await activeLocale();
  return {
    title: `${t(locale, 'appName')} — ${t(locale, 'appTagline')}`,
    description: t(locale, 'appDescription'),
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await activeLocale();
  return (
    <html lang={localeTag(locale)} dir={dir(locale)}>
      <body className={vazir.variable}>
        <LocaleProvider initial={locale}>
          <SkipLink />
          <PlayerProvider>
            {children}
            <PlayerDock />
            <CommandPalette />
          </PlayerProvider>
        </LocaleProvider>
        <script dangerouslySetInnerHTML={{ __html: `if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}))}` }} />
      </body>
    </html>
  );
}
