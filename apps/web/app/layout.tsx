import type { Metadata } from 'next';
import { Suspense } from 'react';
import { cookies, headers } from 'next/headers';
import {
  dir,
  LOCALE_COOKIE,
  localeTag,
  resolveLocale,
  t,
  type Locale,
} from '@kanzhe/core';
import { LocaleProvider, SkipLink } from './i18n';
import { RouteLoading } from './components/RouteLoading';
import { BootSplash } from './components/BootSplash';
import { PlayerProvider } from './player';
import { CommandPalette } from './command-palette';
import { LiveUpdates } from './live-updates';
import { TelegramAutoLogin } from './telegram-auto-login';
import { BrandingProvider } from './components/BrandingProvider';
import { ImageFallback } from './components/ImageFallback';
import { KanzheShell } from './components/KanzheShell';
import { IosInstallBanner } from './components/IosInstallBanner';
import './fonts.css';
import './globals.css';
import './kanzhe.css';
import './kanzhe-pro.css';
import './studio.css';

/** The visitor's locale, known before the first paint because it is a cookie. */
async function activeLocale(): Promise<Locale> {
  return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
}

/**
 * Origin used to turn the routes' relative OG/Twitter image URLs into absolute
 * ones — crawlers do not resolve relative URLs. A deploy declares
 * `NEXT_PUBLIC_WEB_URL`; behind a proxy we fall back to the forwarded host of
 * the request being rendered. The host header is attacker-controlled, so it is
 * shape-checked before it becomes a URL.
 */
const FALLBACK_ORIGIN = 'http://localhost:3100';

/** Validate a forwarded Host before it is allowed to become an absolute URL. */
function originFromHost(host: string, hinted: string | undefined): string | null {
  // Host is attacker-controlled: allow only the characters a host/port can
  // legally contain, and cap the length so a giant header cannot be echoed.
  if (!host || host.length > 255 || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) return null;

  const isIpv6 = host.startsWith('[');
  const close = host.indexOf(']');
  if (isIpv6 && close < 0) return null;
  const hostname = isIpv6 ? host.slice(1, close) : host.split(':')[0];
  if (!hostname) return null;
  // Bare (unbracketed) IPv6 has more than one colon and cannot be a host:port.
  if (!isIpv6 && host.split(':').length > 2) return null;

  const portText = isIpv6 ? host.slice(close + 1).replace(/^:/, '') : (host.split(':')[1] ?? '');
  if (portText && (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535)) {
    return null;
  }

  const proto = hinted === 'http' || hinted === 'https'
    ? hinted
    : /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ? 'http' : 'https';
  return `${proto}://${host}`;
}

async function metadataOrigin(): Promise<string> {
  // Any of these reads/parses can throw on a hostile or merely malformed
  // header. A metadata URL must never take the page down with it.
  try {
    const explicit = process.env.NEXT_PUBLIC_WEB_URL?.trim();
    if (explicit) {
      const parsed = new URL(explicit);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
    }
  } catch {
    // Fall through to the request's forwarded host.
  }

  try {
    const h = await headers();
    const host = (h.get('x-forwarded-host') ?? h.get('host') ?? '').split(',')[0].trim();
    const hinted = h.get('x-forwarded-proto')?.split(',')[0].trim();
    return originFromHost(host, hinted) ?? FALLBACK_ORIGIN;
  } catch {
    return FALLBACK_ORIGIN;
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await activeLocale();
  return {
    metadataBase: new URL(await metadataOrigin()),
    title: `${t(locale, 'appName')} — ${t(locale, 'appTagline')}`,
    description: t(locale, 'appDescription'),
    manifest: '/manifest.webmanifest',
    appleWebApp: {
      capable: true,
      title: t(locale, 'appName'),
      statusBarStyle: 'black-translucent',
    },
    icons: {
      icon: '/icon-192.png',
      apple: '/icon-192.png',
    },
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await activeLocale();
  // Nonce for the inline scripts below (production only; set by middleware.ts).
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  // suppressHydrationWarning: the inline boot/palette scripts below set
  // data-boot, data-theme and data-palette on <html> before React hydrates,
  // which is intentional and must not surface as a hydration error.
  return (
    <html lang={localeTag(locale)} dir={dir(locale)} suppressHydrationWarning>
      <body>
        {/* Apply the stored UI font before first paint so a reload never flashes the default face. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: "try{var f=localStorage.getItem('jm_web_font');var ok=['iransans','iranyekan','vazirmatn','sahel','shabnam','estedad','gandom'];if(ok.indexOf(f)<0)f='iransans';document.documentElement.setAttribute('data-font',f)}catch(e){}" }} />
        {/* Brand beat for the first entry of a session. The script runs before the
            overlay is parsed, so returning visitors and framed embeds never see a flash. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: `try{var seen=false;try{seen=sessionStorage.getItem('jm_boot_seen')==='1'}catch(e){}if(seen||window.top!==window.self){document.documentElement.setAttribute('data-boot','skip')}else{try{sessionStorage.setItem('jm_boot_seen','1')}catch(e){}setTimeout(function(){if(document.querySelector('.jm-boot'))document.documentElement.setAttribute('data-boot','skip')},3000)}}catch(e){}` }} />
        <BootSplash label={t(locale, 'loading')} />
        {/* Restore the palette before the first paint. The choice lives in
            localStorage, which the server cannot read, so an effect alone
            would flash the default palette on every reload; this runs while
            the document is still parsing, ahead of anything painting. */}
        {/* `jm_web_mode` is the canonical appearance and always wins over the
            legacy `jm_audio.theme`. A legacy OLED choice is migrated once so the
            picker and SoundPanel agree. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: `try{var m=localStorage.getItem('jm_web_mode');if(m!=='dark'&&m!=='oled'&&m!=='light'){var p=JSON.parse(localStorage.getItem('jm_audio')||'{}');if(p&&p.theme==='oled'){m='oled';localStorage.setItem('jm_web_mode','oled')}else{m='dark'}}if(m==='oled'||m==='light')document.documentElement.setAttribute('data-theme',m);else document.documentElement.removeAttribute('data-theme');var pals=['crimson','amber','forest','cobalt','plum','sand'];var map={teal:'crimson',violet:'plum',sunset:'amber',rose:'crimson',ocean:'cobalt',emerald:'forest'};var pal=localStorage.getItem('jm_web_palette');if(pal&&map[pal]){pal=map[pal];localStorage.setItem('jm_web_palette',pal)}if(pals.indexOf(pal)<0)pal='crimson';document.documentElement.setAttribute('data-palette',pal)}catch(e){}` }} />
        <script
          type="application/ld+json"
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'WebSite',
              name: 'Radio Kanzhe',
              alternateName: 'کانژه',
              url: 'https://kanzhe.ir',
              potentialAction: {
                '@type': 'SearchAction',
                target: 'https://kanzhe.ir/?q={search_term_string}',
                'query-input': 'required name=search_term_string',
              },
            }),
          }}
        />
        <LocaleProvider initial={locale}>
          {/* Every cover is hotlinked; swap a dead one for a placeholder. */}
          <ImageFallback />
          <SkipLink />
          <BrandingProvider>
            {/* Desktop top navigation (Phase 5 §3): primary row + search action
                + account/settings menu. Mobile keeps MobileBottomNav below. */}
            <PlayerProvider>
              {/* Route segments may suspend while their metadata/data resolves;
                  the shell (sidebar + topbar + player + dock) stays mounted. */}
              <KanzheShell>
                <Suspense fallback={<RouteLoading label={t(locale, 'loading')} />}>
                  {children}
                </Suspense>
              </KanzheShell>
              <IosInstallBanner />
              <CommandPalette />
              {/* Listens for the API's SSE stream so a crawl that just landed is
                  one click away instead of invisible until the next reload. */}
              <LiveUpdates />
              <TelegramAutoLogin />
            </PlayerProvider>
          </BrandingProvider>
        </LocaleProvider>
        {/* Only register the service worker in production; in dev mode, unregister any stale SW so Next.js chunks never mismatch. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: process.env.NODE_ENV === 'production' ? `if('serviceWorker' in navigator){var __jmPlaying=function(){try{return typeof window.__jmPlayer==='function'&&!!window.__jmPlayer().playing}catch(e){return false}};var __jmHadController=!!navigator.serviceWorker.controller;var __jmAsk=function(w){if(!w||__jmPlaying())return;try{w.postMessage({type:'SKIP_WAITING'})}catch(e){}};var __jmWatch=function(w){if(!w)return;w.addEventListener('statechange',function(){if(w.state==='installed'&&!__jmPlaying())__jmAsk(w)})};window.addEventListener('load',function(){navigator.serviceWorker.register('/sw.js').then(function(r){if(r.waiting)__jmAsk(r.waiting);__jmWatch(r.installing);r.addEventListener('updatefound',function(){__jmWatch(r.installing)})}).catch(function(){});var reloading=false;navigator.serviceWorker.addEventListener('controllerchange',function(){if(!__jmHadController){__jmHadController=true;return}if(reloading||__jmPlaying())return;reloading=true;window.location.reload()})})}` : `if('serviceWorker' in navigator){navigator.serviceWorker.getRegistrations().then(rs=>rs.forEach(r=>r.unregister())).catch(()=>{})}` }} />
      </body>
    </html>
  );
}
