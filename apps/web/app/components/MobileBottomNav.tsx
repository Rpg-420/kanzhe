'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { IconDisc, IconHeadphones, IconHome, IconMusic, IconUser } from './Icons';

const TABS = [
  { href: '/', Icon: IconHome, label: 'خانه' },
  { href: '/archive', Icon: IconMusic, label: 'آرشیو' },
  { href: '/albums', Icon: IconDisc, label: 'آلبوم‌ها' },
  { href: '/room', Icon: IconHeadphones, label: 'اتاق' },
  { href: '/profile', Icon: IconUser, label: 'پروفایل' },
];

export function MobileBottomNav() {
  const pathname = usePathname() ?? '/';
  if (pathname.startsWith('/embed') || pathname.startsWith('/car') || pathname.startsWith('/admin')) {
    return null;
  }

  return (
    <nav className="jm-mobile-nav" aria-label="ناوبری موبایل">
      {TABS.map(({ href, Icon, label }) => {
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
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
