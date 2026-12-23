'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useBranding } from './BrandingProvider';
import { useLocale } from '../i18n';

export function SiteFooter() {
  const pathname = usePathname() ?? '/';
  const b = useBranding();
  const { t: tr } = useLocale();

  // Keep embed, car mode, and admin shell focused without footer clutter.
  if (pathname.startsWith('/embed') || pathname.startsWith('/car') || pathname.startsWith('/admin')) {
    return null;
  }

  const socials = [
    { key: 'telegram', label: tr('socialTelegram'), href: b.socialLinks.telegram },
    { key: 'instagram', label: tr('socialInstagram'), href: b.socialLinks.instagram },
    { key: 'github', label: tr('socialGithub'), href: b.socialLinks.github },
    { key: 'website', label: tr('socialWebsite'), href: b.socialLinks.website },
  ].filter((s) => Boolean(s.href));

  return (
    <footer
      style={{
        maxWidth: 1020,
        margin: '32px auto 110px',
        padding: '16px 20px',
        borderTop: '1px solid var(--border)',
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
        fontSize: 12,
        color: 'var(--muted)',
      }}
    >
      <div>
        <strong style={{ color: 'var(--fg)' }}>{b.brandName}</strong>
        {b.footerText ? ` · ${b.footerText}` : ''}
      </div>
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <Link href="/archive" style={{ color: 'var(--muted)' }}>{tr('topNavArchive')}</Link>
        <Link href="/albums" style={{ color: 'var(--muted)' }}>{tr('topNavAlbums')}</Link>
        <Link href="/karaoke" style={{ color: 'var(--muted)' }}>{tr('navKaraoke')}</Link>
        <Link href="/privacy" style={{ color: 'var(--muted)' }}>{tr('privacyPolicy')}</Link>
        <a
          href="https://kanzhe.ir/downloads/jamio-mobile.apk"
          style={{
            color: 'var(--on-accent)',
            background: 'var(--accent)',
            padding: '4px 12px',
            borderRadius: 999,
            fontWeight: 700,
            fontSize: 11.5,
          }}
        >
          {tr('downloadAndroidApp')}
        </a>
        {socials.map((s) => (
          <a key={s.key} href={s.href} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>
            {s.label}
          </a>
        ))}
      </div>
    </footer>
  );
}
