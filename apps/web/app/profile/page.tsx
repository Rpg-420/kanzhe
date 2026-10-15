'use client';

/** Public profile & insights — follows, release radar, everything from real tables. */
import { useCallback, useEffect, useState } from 'react';
import type { Track } from '@jamiomusic/core';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';
const faNum = (n: number | string) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

export default function ProfilePage() {
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ displayName: string; email: string; role: string } | null>(null);
  const [likes, setLikes] = useState<Track[]>([]);
  const [recent, setRecent] = useState<Track[]>([]);
  const [follows, setFollows] = useState<Array<{ id: string; name: string }>>([]);
  const [notifs, setNotifs] = useState<Array<{ trackId: string; title: string; artistName: string; at: string }>>([]);

  const H = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const load = useCallback(async () => {
    if (!token) return;
    const meR = await fetch(`${API}/api/v1/auth/me`, { headers: H() });
    if (meR.ok) setMe((await meR.json()).user);
    const likeR = await fetch(`${API}/api/v1/likes`, { headers: H() });
    if (likeR.ok) setLikes((await likeR.json()).tracks ?? []);
    const recR = await fetch(`${API}/api/v1/recent`, { headers: H() });
    if (recR.ok) setRecent((await recR.json()).tracks ?? []);
    const folR = await fetch(`${API}/api/v1/follows`, { headers: H() });
    if (folR.ok) setFollows((await folR.json()).artists ?? []);
    const nR = await fetch(`${API}/api/v1/notifications`, { headers: H() });
    if (nR.ok) setNotifs((await nR.json()).notifications ?? []);
  }, [token, H]);

  useEffect(() => {
    const saved = localStorage.getItem('jm_token');
    if (!saved) return;
    setToken(saved);
    load();
  }, [load]);

  const unfollow = async (id: string) => {
    await fetch(`${API}/api/v1/artists/${id}/follow`, { method: 'DELETE', headers: H() });
    load();
  };

  if (!token) return <main style={wrap}><p style={{ color: 'var(--muted)' }}>برای پروفایل ابتدا وارد شو.</p></main>;

  return (
    <main style={wrap}>
      <header style={headerRow}>
        <h1 style={{ fontSize: 24, margin: 0 }}>پروفایل{me ? `: ${me.displayName}` : ''}</h1>
        <a href="/" style={{ color: 'var(--accent)' }}>← پلیر</a>
      </header>

      <section style={card}>
        <h2 style={h2}>🔔 رادار ریلیز (۱۴ روز اخیر)</h2>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {notifs.map((n) => (
            <li key={n.trackId} style={row}>
              <b>{n.artistName}</b> — {n.title}
              <span style={{ color: 'var(--muted)', fontSize: 12, marginInlineStart: 8 }}>
                {new Date(n.at).toLocaleDateString('fa-IR')}
              </span>
            </li>
          ))}
          {notifs.length === 0 && <li style={{ color: 'var(--muted)' }}>ریلیز جدیدی از فالوها نیست (یا هنوز کسی را فالو نکردی)</li>}
        </ul>
      </section>

      <section style={card}>
        <h2 style={h2}>هنرمندهای فالوشده ({faNum(follows.length)})</h2>
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {follows.map((a) => (
            <li key={a.id} style={chip}>
              {a.name}
              <button onClick={() => unfollow(a.id)} style={{ ...chipx, marginInlineStart: 6 }} title="آنفالو">×</button>
            </li>
          ))}
          {follows.length === 0 && <li style={{ color: 'var(--muted)' }}>از پلیر هنرمندها را فالو کن تا ریلیزهایشان اینجا بیاید</li>}
        </ul>
      </section>

      <section style={card}>
        <h2 style={h2}>آمار واقعی من</h2>
        <p style={{ color: 'var(--muted)' }}>
          {faNum(likes.length)} لایک · {faNum(recent.length)} پخش اخیر
        </p>
      </section>

      <section style={card}>
        <h2 style={h2}>لایکشدهها ({faNum(likes.length)})</h2>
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
const chip: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 999, padding: '4px 14px' };
const chipx: React.CSSProperties = { background: 'transparent', color: 'var(--muted)', border: 'none', cursor: 'pointer', fontSize: 14 };
