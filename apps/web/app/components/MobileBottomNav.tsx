'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { IconDisc, IconHeadphones, IconHome, IconMusic, IconUser } from './Icons';
import { useLocale } from '../i18n';
import type { MessageKey } from '@jamiomusic/core';

const TABS: Array<{ href: string; Icon: typeof IconHome; key: MessageKey }> = [
  { href: '/', Icon: IconHome, key: 'home' },
  { href: '/archive', Icon: IconMusic, key: 'topNavArchive' },
  { href: '/albums', Icon: IconDisc, key: 'topNavAlbums' },
  { href: '/room', Icon: IconHeadphones, key: 'navRoomShort' },
  { href: '/profile', Icon: IconUser, key: 'profile' },
];

export function MobileBottomNav() {
  const { t: tr } = useLocale();
  const pathname = usePathname() ?? '/';
  if (pathname.startsWith('/embed') || pathname.startsWith('/car') || pathname.startsWith('/admin')) {
    return null;
  }

  return (
    <nav className="jm-mobile-nav" aria-label={tr('mobileMenuLabel')}>
      {TABS.map(({ href, Icon, key }) => {
        const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              fontSize: 11,
              fontWeight: active ? 700 : 500,
              color: active ? 'var(--accent)' : 'var(--muted)',
              background: active ? 'var(--accent-soft)' : 'transparent',
              padding: '6px 12px',
              borderRadius: 12,
              textDecoration: 'none',
              transition: 'background 0.15s ease, color 0.15s ease',
            }}
          >
            <Icon size={18} />
            <span>{tr(key)}</span>
          </Link>
        );
      })}
    </nav>
  );
}
