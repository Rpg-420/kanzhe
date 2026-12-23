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
            aria-current={active ? 'page' : undefined}
            className={active ? 'jm-mobile-nav-link is-active' : 'jm-mobile-nav-link'}
          >
            <span className="jm-mobile-nav-glyph">
              <Icon size={20} />
            </span>
            <span className="jm-mobile-nav-label">{tr(key)}</span>
            <span className="jm-mobile-nav-marker" aria-hidden="true" />
          </Link>
        );
      })}
    </nav>
  );
}
