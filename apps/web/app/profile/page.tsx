'use client';

/** Public profile & personal insights — everything from real tables. */
import { useCallback, useEffect, useState } from 'react';
import type { Track } from '@jamiomusic/core';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';
const faNum = (n: number | string) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

export default function ProfilePage() {
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ displayName: string; email: string; role: string } | null>(null);
  const [likes, setLikes] = useState<Track[]>([]);
  const [recent, setRecent] = useState<Track[]>([]);

  const H = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  useEffect(() => {
    const saved = localStorage.getItem('jm_token');
    if (!saved) return;
    setToken(saved);
    (async () => {
      const meR = await fetch(`${API}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${saved}` } });
      if (meR.ok) setMe((await meR.json()).user);
      const likeR = await fetch(`${API}/api/v1/likes`, { headers: { Authorization: `Bearer ${saved}` } });
      if (likeR.ok) setLikes((await likeR.json()).tracks ?? []);
      const recR = await fetch(`${API}/api/v1/recent`, { headers: { Authorization: `Bearer ${saved}` } });
      if (recR.ok) setRecent((await recR.json()).tracks ?? []);
    })();
  }, []);

  if (!token) return <main style={wrap}><p style={{ color: 'var(--muted)' }}>برای پروفایل ابتدا وارد شو.</p></main>;

  return (
    <main style={wrap}>
      <header style={headerRow}>
        <h1 style={{ fontSize: 24, margin: 0 }}>پروفایل{me ? `: ${me.displayName}` : ''}</h1>
        <a href="/" style={{ color: 'var(--accent)' }}>← پلیر</a>
      </header>

      <section style={card}>
        <h2 style={h2}>آمار واقعی من</h2>
        <p style={{ color: 'var(--muted)' }}>
          {faNum(likes.length)} ترانه لایکشده · {faNum(recent.length)} ترک در پخشهای اخیر
        </p>
      </section>

      <section style={card}>
        <h2 style={h2}>لایکشدهها</h2>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {likes.map((t) => <li key={t.id} style={row}>♪ {t.title} — <span style={{ color: 'var(--muted)' }}>{t.artistName}</span></li>)}
          {likes.length === 0 && <li style={{ color: 'var(--muted)' }}>هنوز چیزی لایک نکردی</li>}
        </ul>
      </section>

      <section style={card}>
        <h2 style={h2}>پخشهای اخیر</h2>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {recent.map((t) => <li key={t.id} style={row}>{t.title} — <span style={{ color: 'var(--muted)' }}>{t.artistName}</span></li>)}
          {recent.length === 0 && <li style={{ color: 'var(--muted)' }}>تاریخچهای ثبت نشده</li>}
        </ul>
      </section>
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 720, marginInline: 'auto', padding: '36px 20px' };
const headerRow: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px', marginBottom: 14 };
const h2: React.CSSProperties = { fontSize: 16, margin: '0 0 8px' };
const row: React.CSSProperties = { padding: '6px 0', borderBottom: '1px solid var(--border)' };
