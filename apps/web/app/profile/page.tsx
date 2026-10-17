'use client';

/** Public profile & insights — follows, release radar, everything from real tables. */
import { useCallback, useEffect, useState } from 'react';
import { faNum, type Track } from '@jamiomusic/core';
import {
  Button,
  Card,
  MutedText,
  PageHeader,
  SectionTitle,
  chip,
  field,
  listRow,
  mutedText,
  pageWrap,
} from '@jamiomusic/ui';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';

export default function ProfilePage() {
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ displayName: string; email: string; role: string } | null>(null);
  const [likes, setLikes] = useState<Track[]>([]);
  const [recent, setRecent] = useState<Track[]>([]);
  const [follows, setFollows] = useState<Array<{ id: string; name: string }>>([]);
  const [notifs, setNotifs] = useState<Array<{ trackId: string; title: string; artistName: string; at: string }>>([]);
  const [impTitle, setImpTitle] = useState('');
  const [impText, setImpText] = useState('');
  const [impMsg, setImpMsg] = useState('');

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

  const importPlaylist = async () => {
    if (!impText.trim()) return;
    const res = await fetch(`${API}/api/v1/playlists/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ title: impTitle, text: impText }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setImpMsg(d.error ?? 'خطا در ورود'); return; }
    const unmatched = (d.unmatched ?? []).length;
    setImpMsg(`«${d.playlist.title}» ساخته شد — ${faNum((d.matched ?? []).length)} تطبیق${unmatched ? `، ${faNum(unmatched)} بدون تطبیق` : ''}`);
    setImpText('');
    setImpTitle('');
  };

  if (!token) return <main id="main" style={pageWrap}><p style={mutedText}>برای پروفایل ابتدا وارد شو.</p></main>;

  return (
    <main id="main" style={pageWrap}>
      <PageHeader
        title={`پروفایل${me ? `: ${me.displayName}` : ''}`}
        right={<a href="/" style={{ color: 'var(--accent)' }}>← پلیر</a>}
      />

      <Card>
        <SectionTitle>🔔 رادار ریلیز (۱۴ روز اخیر)</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {notifs.map((n) => (
            <li key={n.trackId} style={listRow}>
              <b>{n.artistName}</b> — {n.title}
              <span style={{ ...mutedText, fontSize: 12, marginInlineStart: 8 }}>
                {new Date(n.at).toLocaleDateString('fa-IR')}
              </span>
            </li>
          ))}
          {notifs.length === 0 && <li style={mutedText}>ریلیز جدیدی از فالوها نیست (یا هنوز کسی را فالو نکردی)</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>هنرمندهای فالوشده ({faNum(follows.length)})</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {follows.map((a) => (
            <li key={a.id} style={{ ...chip, display: 'flex', alignItems: 'center' }}>
              {a.name}
              <button
                onClick={() => unfollow(a.id)}
                style={{ background: 'transparent', color: 'var(--muted)', border: 'none', cursor: 'pointer', fontSize: 14, marginInlineStart: 6 }}
                title="آنفالو"
              >
                ×
              </button>
            </li>
          ))}
          {follows.length === 0 && <li style={mutedText}>از پلیر هنرمندها را فالو کن تا ریلیزهایشان اینجا بیاید</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>آمار واقعی من</SectionTitle>
        <p style={mutedText}>
          {faNum(likes.length)} لایک · {faNum(recent.length)} پخش اخیر
        </p>
      </Card>

      <Card>
        <SectionTitle>لایک‌شده‌ها ({faNum(likes.length)})</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {likes.map((t) => <li key={t.id} style={listRow}>♪ {t.title} — <MutedText>{t.artistName}</MutedText></li>)}
          {likes.length === 0 && <li style={mutedText}>هنوز چیزی لایک نکردی</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>پخش‌های اخیر</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {recent.map((t) => <li key={t.id} style={listRow}>{t.title} — <MutedText>{t.artistName}</MutedText></li>)}
          {recent.length === 0 && <li style={mutedText}>تاریخچه‌ای ثبت نشده</li>}
        </ul>
      </Card>
      <Card>
        <SectionTitle>📥 ورود پلی‌لیست (paste list)</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>
          هر خط یک ترک: «خواننده - عنوان» یا فقط «عنوان». هر خط فازی با آرشیو تطبیق داده می‌شود و خط‌های بی‌نتیجه گزارش می‌شوند.
        </p>
        <input
          value={impTitle}
          onChange={(e) => setImpTitle(e.target.value)}
          placeholder="نام پلی‌لیست (اختیاری)"
          style={{ ...field, marginBottom: 8 }}
        />
        <textarea
          value={impText}
          onChange={(e) => setImpText(e.target.value)}
          placeholder={'1. خواننده - عنوان\n2. یک ترک دیگر'}
          rows={5}
          style={{ ...field, width: '100%', boxSizing: 'border-box', marginBottom: 8 }}
        />
        <Button onClick={importPlaylist}>وارد کن</Button>
        {impMsg && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 0 }}>{impMsg}</p>}
      </Card>
    </main>
  );
}
