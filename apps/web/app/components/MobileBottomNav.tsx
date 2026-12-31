'use client';

import { IconDownload } from './Icons';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** Mobile bottom navigation, matching the Kanzhe Pro concept. */
export function MobileBottomNav() {
  const pathname = usePathname() ?? '/';
  const is = (match: string) => (match === '/' ? pathname === '/' : pathname.startsWith(match));

  return (
    <nav className="mobile-nav" aria-label="ناوبری موبایل">
      <Link href="/" className={is('/') ? 'active' : undefined}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round">
          <path d="m4 11 8-7 8 7v9H4z" />
        </svg>
        خانه
      </Link>
      <button type="button" onClick={() => window.dispatchEvent(new Event('jm-command-open'))}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        کشف
      </button>
      <Link href="/radio" className={is('/radio') ? 'active' : undefined}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
          <circle cx="12" cy="12" r="2" />
          <path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4" />
        </svg>
        رادیو
      </Link>
      <Link href="/profile" className={is('/profile') ? 'active' : undefined}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
          <path d="M4 6h16M4 12h16M4 18h10" />
        </svg>
        کتابخانه
      </Link>
      <Link href="/apps" aria-current={is('/apps') ? 'page' : undefined} className={is('/apps') ? 'active' : undefined}>
        <IconDownload size={20} />
        نصب اپ
      </Link>
    </nav>
  );
}
