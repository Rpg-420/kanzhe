'use client';

/**
 * /apps — dedicated landing page for every Kanzhe client: Android APKs (read
 * live from /api/v1/app/release), the installable PWA, iOS web app and the
 * Telegram/Bale bots. New clients (desktop, etc.) get a card here later.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CommunityLinks } from '../community-links';

interface Release {
  versionCode?: number;
  versionName?: string;
  apkUrl?: string | null;
  apkUrl32?: string | null;
  apkUrlUniversal?: string | null;
  sizeBytes?: number | null;
  publishedAt?: string | null;
  notes?: string | null;
}

const card: React.CSSProperties = {
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 16,
  padding: '18px 20px',
  marginBottom: 16,
};
const h2: React.CSSProperties = { fontSize: 17, margin: '0 0 8px' };
const p: React.CSSProperties = { fontSize: 14, lineHeight: 1.9, margin: '6px 0' };
const primary: React.CSSProperties = {
  background: 'var(--accent)',
  color: 'var(--on-accent)',
  fontWeight: 700,
  padding: '11px 18px',
  borderRadius: 12,
  textDecoration: 'none',
  fontSize: 14,
  display: 'inline-block',
};
const secondary: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--fg)',
  border: '1px solid var(--border)',
  padding: '11px 18px',
  borderRadius: 12,
  textDecoration: 'none',
  fontSize: 14,
  display: 'inline-block',
};
const row: React.CSSProperties = { display: 'flex', gap: 10, flexWrap: 'wrap', margin: '12px 0' };

const mb = (bytes?: number | null): string => {
  if (!bytes || !Number.isFinite(bytes)) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export default function AppsPage() {
  const [rel, setRel] = useState<Release | null>(null);
  useEffect(() => {
    let alive = true;
    fetch('/api/v1/app/release')
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { release?: Release | null } | null) => {
        if (alive) setRel(j?.release ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const arm64 = rel?.apkUrl || 'https://kanzhe.ir/downloads/kanzhe-mobile.apk';
  const uni = rel?.apkUrlUniversal || 'https://kanzhe.ir/downloads/kanzhe-mobile-universal.apk';
  const v7a = rel?.apkUrl32 || 'https://kanzhe.ir/downloads/kanzhe-mobile-v7a.apk';

  return (
    <main id="main" style={{ maxWidth: 860, margin: '0 auto', padding: '32px 20px 72px' }}>
      <h1 style={{ fontSize: 26, marginBottom: 6 }}>اپلیکیشن‌های کانژه</h1>
      <p style={{ color: 'var(--muted)', marginTop: 0 }}>
        هر کلاینتی که برای کانژه می‌سازیم اینجا جمع می‌شود: اندروید، وب‌اپ (PWA)، iOS و ربات‌ها.
        {rel?.versionName ? ` نسخه‌ی فعلی اندروید: ${rel.versionName}` : ''}
      </p>

      <section style={card}>
        <h2 style={h2}>📱 اندروید (فایل APK)</h2>
        <p style={p}>نسخه‌ی arm64 برای بیشتر گوشی‌های امروزی سبک‌تر است؛ اگر مطمئن نیستی universal را بگیر.</p>
        <div style={row}>
          <a href={arm64} download style={primary}>دانلود arm64 {rel?.apkUrl && rel?.sizeBytes ? `(${mb(rel.sizeBytes)})` : ''}</a>
          <a href={uni} download style={secondary}>دانلود universal</a>
          <a href={v7a} download style={secondary}>دانلود ۳۲ بیتی (v7a)</a>
        </div>
        <p style={{ ...p, color: 'var(--muted)' }}>
          لینک دانلود: <span dir="ltr">{arm64}</span>
        </p>
        {rel?.notes ? <p style={{ ...p, color: 'var(--muted)' }}>تغییرات: {rel.notes}</p> : null}
        <p style={p}>
          برای راهنمای گام‌به‌گام نصب و رفع هشدار Play Protect، صفحه‌ی <Link href="/install" style={{ color: 'var(--accent)' }}>نصب</Link> را ببین.
        </p>
      </section>

      <section style={card}>
        <h2 style={h2}>🌐 وب‌اپ و iOS</h2>
        <p style={p}>
          نسخه‌ی موبایل سایت روی <a href="https://m.kanzhe.ir/" style={{ color: 'var(--accent)' }} dir="ltr">m.kanzhe.ir</a> است و به‌صورت PWA قابل نصب روی صفحه‌ی اصلی گوشی است.
        </p>
        <div style={row}>
          <a href="https://m.kanzhe.ir/" style={primary}>باز کردن نسخه‌ی موبایل</a>
          <Link href="/install" style={secondary}>راهنمای نصب وب‌اپ</Link>
        </div>
        <p style={{ ...p, color: 'var(--muted)' }}>
          iOS: از Safari گزینه‌ی Share ← «Add to Home Screen» را بزن تا مثل اپ نصب شود.
        </p>
      </section>

      <section style={card}>
        <h2 style={h2}>🤖 ربات‌ها و کانال‌ها</h2>
        <p style={p}>جست‌وجو، پخش داخل تلگرام/بله، دریافت اپلیکیشن و پشتیبانی از طریق ربات‌ها هم در دسترس است.</p>
        <div style={row}>
          <a href="https://t.me/kanzhebot" target="_blank" rel="noreferrer noopener" style={primary}>ربات تلگرام</a>
          <a href="https://ble.ir/kanzhebot" target="_blank" rel="noreferrer noopener" style={secondary}>ربات بله</a>
        </div>
      </section>

      <CommunityLinks />

      <section style={card}>
        <h2 style={h2}>🖥 دسکتاپ</h2>
        <p style={{ ...p, color: 'var(--muted)' }}>کلاینت دسکتاپ به‌زودی — تا آن زمان از نسخه‌ی وب استفاده کن.</p>
      </section>
    </main>
  );
}
