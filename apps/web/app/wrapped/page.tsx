'use client';

/**
 * Personal Wrapped — a year of the listener's real PlayEvents, aggregated.
 * Nothing here is simulated: if there are no plays, it says so.
 */
import { useCallback, useEffect, useState } from 'react';
import { faNum } from '@jamiomusic/core';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';

interface TopTrack { id: string; title: string; artistName: string; coverUrl: string | null; plays: number }
interface CountRow { name: string; count: number }
interface Wrapped {
  year: number;
  totals: { plays: number; minutes: number; distinctTracks: number; distinctArtists: number; activeDays: number };
  topTracks: TopTrack[];
  topArtists: CountRow[];
  topSources: CountRow[];
  byHour: number[];
  peakHour: number | null;
}

export default function WrappedPage() {
  const [token, setToken] = useState<string | null>(null);
  const [year, setYear] = useState(new Date().getFullYear());
  const [data, setData] = useState<Wrapped | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(async (t: string, y: number) => {
    const res = await fetch(`${API}/api/v1/me/wrapped?year=${y}`, { headers: { Authorization: `Bearer ${t}` } });
    if (res.status === 401) { setErr('برای دیدن Wrapped ابتدا وارد شو.'); return; }
    if (!res.ok) { setErr('بارگذاری ناموفق بود.'); return; }
    setErr('');
    setData(await res.json());
  }, []);

  useEffect(() => {
    const t = localStorage.getItem('jm_token');
    setToken(t);
    if (t) load(t, year);
  }, [load, year]);

  const maxHour = data?.byHour?.length ? Math.max(...data.byHour, 1) : 1;

  return (
    <main id="main" style={wrap}>
      <header style={headerRow}>
        <h1 style={{ fontSize: 26, margin: 0 }}>Wrapped من</h1>
        <a href="/" style={{ color: 'var(--accent)' }}>← بازگشت به پلیر</a>
      </header>

      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        {[year, year - 1, year - 2].map((y) => (
          <button key={y} onClick={() => setYear(y)} style={y === year ? btn : btnGhost}>{faNum(y)}</button>
        ))}
      </div>

      {err && <p style={card}>{err}</p>}

      {data && data.totals.plays === 0 && (
        <p style={card}>امسال هنوز چیزی گوش ندادی — اولین پخش را که ثبت کنی، اینجا ساخته میشود.</p>
      )}

      {data && data.totals.plays > 0 && (
        <>
          <section style={card}>
            <h2 style={h2}>سال {faNum(data.year)} در یک نگاه</h2>
            <div style={statGrid}>
              <Stat label="پخش" value={faNum(data.totals.plays)} />
              <Stat label="دقیقه" value={faNum(data.totals.minutes)} />
              <Stat label="ترکهای متفاوت" value={faNum(data.totals.distinctTracks)} />
              <Stat label="هنرمندان متفاوت" value={faNum(data.totals.distinctArtists)} />
              <Stat label="روزهای فعال" value={faNum(data.totals.activeDays)} />
              {data.peakHour !== null && <Stat label="ساعت اوج" value={`${faNum(data.peakHour)}:۰۰`} />}
            </div>
          </section>

          <section style={card}>
            <h2 style={h2}>پرتکرارترین ترکها</h2>
            <ol style={{ paddingInlineStart: 20, display: 'grid', gap: 8 }}>
              {data.topTracks.map((t, i) => (
                <li key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <b style={{ color: 'var(--accent)' }}>{faNum(i + 1)}</b>
                  <a href={`/artist/${encodeURIComponent(t.artistName)}`} style={{ flex: 1, color: 'inherit', textDecoration: 'none' }}>
                    {t.title} — <span style={{ color: 'var(--muted)' }}>{t.artistName}</span>
                  </a>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>{faNum(t.plays)} پخش</span>
                </li>
              ))}
            </ol>
          </section>

          <section style={card}>
            <h2 style={h2}>هنرمندهای برتر</h2>
            <div style={{ display: 'grid', gap: 6 }}>
              {data.topArtists.map((a) => (
                <div key={a.name} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{a.name}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>{faNum(a.count)} پخش</span>
                </div>
              ))}
            </div>
          </section>

          <section style={card}>
            <h2 style={h2}>توزیع ساعتی</h2>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 120 }}>
              {data.byHour.map((v, h) => (
                <div key={h} title={`${faNum(h)}:۰۰ — ${faNum(v)}`} style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', height: '100%' }}>
                  <div style={{ height: `${Math.round((v / maxHour) * 100)}%`, background: 'var(--accent)', borderRadius: 3, minHeight: v ? 3 : 0 }} />
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--muted)', fontSize: 11, marginTop: 4 }}>
              <span>۰</span><span>۱۲</span><span>۲۳</span>
            </div>
          </section>

          <section style={card}>
            <h2 style={h2}>از کجا گوش دادی</h2>
            <div style={{ display: 'grid', gap: 6 }}>
              {data.topSources.map((s) => (
                <div key={s.name} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ direction: 'ltr' }}>{s.name}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>{faNum(s.count)} پخش</span>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {!token && <p style={card}>برای دیدن Wrapped ابتدا در صفحهٔ اصلی وارد شو.</p>}
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '12px 14px' }}>
      <div style={{ fontSize: 22, fontWeight: 800 }}>{value}</div>
      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{label}</div>
    </div>
  );
}

const wrap: React.CSSProperties = { maxWidth: 760, marginInline: 'auto', padding: '36px 20px' };
const headerRow: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px', marginBottom: 16 };
const h2: React.CSSProperties = { fontSize: 17, margin: '0 0 12px' };
const statGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '8px 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit' };
