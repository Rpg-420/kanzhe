'use client';

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { API } from '../api';
import { useLocale } from '../i18n';
import type { MessageKey } from '@jamiomusic/core';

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

export function defaultSiteBranding(t: (key: MessageKey) => string): SiteBranding {
  return {
    brandName: 'کانژه',
    tagline: t('brandTagline'),
    description: t('brandDescription'),
    logoLightUrl: '/icon.svg',
    logoDarkUrl: '/icon.svg',
    faviconUrl: '/icon.svg',
    // Empty = let the CSS token palette win; an admin-configured hex still overrides.
    accentColor: '',
    secondaryColor: '',
    heroTitle: t('brandHeroTitle'),
    heroSubtitle: t('brandHeroSubtitle'),
    footerText: t('brandFooterText'),
    seoKeywords: t('brandSeoKeywords'),
    socialLinks: { telegram: '', instagram: '', github: '', website: '' },
  };
}

export const DEFAULT_SITE_BRANDING: SiteBranding = defaultSiteBranding((key) => key);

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
  const { locale, t: tr } = useLocale();
  const [branding, setBranding] = useState<SiteBranding>(() => defaultSiteBranding(tr));
  const fromServer = useRef(false);

  // Before the admin's branding arrives (or if it never does), the fallback copy follows the locale.
  useEffect(() => {
    if (!fromServer.current) setBranding(defaultSiteBranding(tr));
  }, [locale, tr]);

  useEffect(() => {
    let active = true;
    void fetch(`${API}/api/v1/branding`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { branding?: SiteBranding } | null) => {
        if (!active || !data?.branding) return;
        fromServer.current = true;
        setBranding(data.branding);
        applyCssAndMeta(data.branding);
      })
      .catch(() => {});

    const onUpdated = (ev: Event) => {
      const next = (ev as CustomEvent<SiteBranding>).detail;
      if (!next) return;
      fromServer.current = true;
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
