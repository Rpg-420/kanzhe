'use client';

/**
 * «کانال‌های ما» — country-aware social links. The Cloudflare Worker's /geo
 * endpoint reports the visitor's country (request.cf.country): visitors inside
 * Iran get the Bale channel, everyone else gets the Telegram channel (which is
 * filtered inside Iran). Falls back to showing both if /geo is unreachable.
 */
import { useEffect, useState } from 'react';

type Geo = { country: string } | null;

export function CommunityLinks() {
  const [geo, setGeo] = useState<Geo | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    fetch('https://gw.rpg.biz.id/geo', { mode: 'cors', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Geo | null) => {
        if (alive) setGeo(j && typeof j.country === 'string' ? j : null);
      })
      .catch(() => {
        if (alive) setGeo(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  const iran = geo?.country === 'IR';
  const showTelegram = geo === null || geo === undefined || !iran;
  const showBale = geo === null || geo === undefined || iran;

  return (
    <section style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: '16px 20px', marginBottom: 16 }}>
      <h2 style={{ fontSize: 17, margin: '0 0 8px' }}>کانال‌های ما</h2>
      <p style={{ fontSize: 13, lineHeight: 1.9, margin: '4px 0 10px', color: 'var(--muted)' }}>
        آرشیو هات کانژه هر روز در کانال‌ها منتشر می‌شود؛ آهنگ‌ها با کاور و فایل قابل‌پخش.
      </p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {showTelegram && (
          <a href="https://t.me/RadioKanzhe" target="_blank" rel="noreferrer noopener" style={btn}>
            📣 کانال تلگرام
          </a>
        )}
        {showBale && (
          <a href="https://ble.ir/radiokanzhe" target="_blank" rel="noreferrer noopener" style={btn}>
            📣 کانال بله
          </a>
        )}
        <a href="https://t.me/kanzhebot" target="_blank" rel="noreferrer noopener" style={btnGhost}>
          🤖 ربات تلگرام
        </a>
        <a href="https://ble.ir/kanzhebot" target="_blank" rel="noreferrer noopener" style={btnGhost}>
          🤖 ربات بله
        </a>
      </div>
    </section>
  );
}

const btn: React.CSSProperties = {
  background: 'var(--accent)',
  color: 'var(--on-accent)',
  fontWeight: 700,
  padding: '9px 16px',
  borderRadius: 12,
  textDecoration: 'none',
  fontSize: 14,
};
const btnGhost: React.CSSProperties = {
  border: '1px solid var(--border)',
  color: 'var(--fg)',
  padding: '9px 16px',
  borderRadius: 12,
  textDecoration: 'none',
  fontSize: 14,
};
