'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { href: '/', icon: '🏠', label: 'خانه' },
  { href: '/archive', icon: '🗂️', label: 'آرشیو' },
  { href: '/albums', icon: '💿', label: 'آلبوم‌ها' },
  { href: '/room', icon: '🎧', label: 'اتاق' },
  { href: '/profile', icon: '👤', label: 'پروفایل' },
];

export function MobileBottomNav() {
  const pathname = usePathname() ?? '/';
  if (pathname.startsWith('/embed') || pathname.startsWith('/car') || pathname.startsWith('/admin')) {
    return null;
  }

  return (
    <nav className="jm-mobile-nav" aria-label="ناوبری موبایل">
      {TABS.map((tab) => {
        const active = tab.href === '/' ? pathname === '/' : pathname.startsWith(tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 2,
              fontSize: 11,
              fontWeight: active ? 700 : 500,
              color: active ? 'var(--accent)' : 'var(--muted)',
              padding: '4px 10px',
              borderRadius: 10,
              textDecoration: 'none',
            }}
          >
            <span style={{ fontSize: 17, lineHeight: 1 }}>{tab.icon}</span>
            <span>{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
