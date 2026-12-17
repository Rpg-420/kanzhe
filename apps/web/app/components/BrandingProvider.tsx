'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { API } from '../api';

export interface SiteBranding {
  brandName: string;
  tagline: string;
  description: string;
  logoLightUrl: string;
  logoDarkUrl: string;
  faviconUrl: string;
  accentColor: string;
  secondaryColor: string;
  heroTitle: string;
  heroSubtitle: string;
  footerText: string;
  seoKeywords: string;
  socialLinks: {
    telegram: string;
    instagram: string;
    github: string;
    website: string;
  };
}

export const DEFAULT_SITE_BRANDING: SiteBranding = {
  brandName: 'کانژه',
  tagline: 'پلیر موزیک فارسی و بین‌المللی',
  description: 'پخش موسیقی با کیفیت بالا، همگام‌سازی بین دستگاه‌ها، هوش مصنوعی و کارائوکه.',
  logoLightUrl: '/icon.svg',
  logoDarkUrl: '/icon.svg',
  faviconUrl: '/icon.svg',
  // Empty = let the CSS token palette win; an admin-configured hex still overrides.
  accentColor: '',
  secondaryColor: '',
  heroTitle: 'موسیقی واقعی، بدون محدودیت',
  heroSubtitle: 'آرشیو شخصی، میکس هوش مصنوعی، اتاق‌های گوش دادن هم‌زمان و کارائوکه',
  footerText: 'ساخته‌شده با عشق برای علاقه‌مندان به موسیقی',
  seoKeywords: 'موسیقی, پلیر موزیک, دانلود آهنگ, استریم موسیقی, Kanzhe Radio',
  socialLinks: { telegram: '', instagram: '', github: '', website: '' },
};

const BrandingCtx = createContext<SiteBranding>(DEFAULT_SITE_BRANDING);

export function useBranding(): SiteBranding {
  return useContext(BrandingCtx);
}

function applyCssAndMeta(b: SiteBranding) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  // The admin's brand colour is only the DEFAULT accent. An inline custom
  // property on <html> outranks every `html[data-palette='…']` rule, which is
  // why the six palette swatches in the theme picker did nothing: the moment the
  // branding provider ran, it froze --accent to the brand colour.
  if (!root.dataset.palette && /^#[0-9a-fA-F]{6}$/.test(b.accentColor)) {
    root.style.setProperty('--accent', b.accentColor);
  }
  if (/^#[0-9a-fA-F]{6}$/.test(b.secondaryColor)) {
    root.style.setProperty('--warning', b.secondaryColor);
  }
  if (b.brandName && b.tagline) {
    document.title = `${b.brandName} — ${b.tagline}`;
  }
  if (b.faviconUrl) {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = b.faviconUrl;
  }
}

export function BrandingProvider({ children }: { children: React.ReactNode }) {
  const [branding, setBranding] = useState<SiteBranding>(DEFAULT_SITE_BRANDING);

  useEffect(() => {
    let active = true;
    void fetch(`${API}/api/v1/branding`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { branding?: SiteBranding } | null) => {
        if (!active || !data?.branding) return;
        setBranding(data.branding);
        applyCssAndMeta(data.branding);
      })
      .catch(() => {});

    const onUpdated = (ev: Event) => {
      const next = (ev as CustomEvent<SiteBranding>).detail;
      if (!next) return;
      setBranding(next);
      applyCssAndMeta(next);
    };
    window.addEventListener('jm-branding-updated', onUpdated);
    return () => {
      active = false;
      window.removeEventListener('jm-branding-updated', onUpdated);
    };
  }, []);

  return <BrandingCtx.Provider value={branding}>{children}</BrandingCtx.Provider>;
}
