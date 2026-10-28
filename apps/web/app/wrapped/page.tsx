'use client';

/**
 * Personal Wrapped — a year of the listener's real PlayEvents, aggregated.
 * Nothing here is simulated: if there are no plays, it says so.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { LocaleToggle, useLocale } from '../i18n';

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
  const { t: tr, num } = useLocale();
  const [token, setToken] = useState<string | null>(null);
  const [year, setYear] = useState(new Date().getFullYear());
  const [data, setData] = useState<Wrapped | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(async (auth: string, y: number) => {
    const res = await fetch(`${API}/api/v1/me/wrapped?year=${y}`, { headers: { Authorization: `Bearer ${auth}` } });
    if (res.status === 401) { setErr(tr('wrappedNeedsLogin')); return; }
    if (!res.ok) { setErr(tr('wrappedLoadFailed')); return; }
    setErr('');
    setData(await res.json());
  }, [tr]);

  useEffect(() => {
    const saved = localStorage.getItem('jm_token');
    setToken(saved);
    if (saved) load(saved, year);
  }, [load, year]);

  const maxHour = data?.byHour?.length ? Math.max(...data.byHour, 1) : 1;

  return (
    <main id="main" style={wrap}>
      <header style={headerRow}>
        <h1 style={{ fontSize: 26, margin: 0 }}>{tr('wrappedTitle')}</h1>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <LocaleToggle />
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        </span>
      </header>

      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        {[year, year - 1, year - 2].map((y) => (
          <button key={y} onClick={() => setYear(y)} aria-pressed={y === year} style={y === year ? btn : btnGhost}>{num(y)}</button>
        ))}
      </div>

      {err && <p style={card} role="alert">{err}</p>}

      {data && data.totals.plays === 0 && (
        <p style={card}>{tr('wrappedEmpty')}</p>
      )}

      {data && data.totals.plays > 0 && (
        <>
          <section style={card}>
            <h2 style={h2}>{tr('yearOverview', { year: num(data.year) })}</h2>
            <div style={statGrid}>
              <Stat label={tr('statPlays')} value={num(data.totals.plays)} />
              <Stat label={tr('statMinutes')} value={num(data.totals.minutes)} />
              <Stat label={tr('statTracks')} value={num(data.totals.distinctTracks)} />
              <Stat label={tr('statArtists')} value={num(data.totals.distinctArtists)} />
              <Stat label={tr('statActiveDays')} value={num(data.totals.activeDays)} />
              {data.peakHour !== null && <Stat label={tr('statPeakHour')} value={tr('hourTick', { h: num(data.peakHour) })} />}
            </div>
          </section>

          <section style={card}>
            <h2 style={h2}>{tr('topTracks')}</h2>
            <ol style={{ paddingInlineStart: 20, display: 'grid', gap: 8 }}>
              {data.topTracks.map((track, i) => (
                <li key={track.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <b style={{ color: 'var(--accent)' }}>{num(i + 1)}</b>
                  <Link href={`/artist/${encodeURIComponent(track.artistName)}`} style={{ flex: 1, color: 'inherit', textDecoration: 'none' }}>
                    {track.title} — <span style={{ color: 'var(--muted)' }}>{track.artistName}</span>
                  </Link>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('playsCount', { n: num(track.plays) })}</span>
                </li>
              ))}
            </ol>
          </section>

          <section style={card}>
            <h2 style={h2}>{tr('topArtists')}</h2>
            <div style={{ display: 'grid', gap: 6 }}>
              {data.topArtists.map((a) => (
                <div key={a.name} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{a.name}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('playsCount', { n: num(a.count) })}</span>
                </div>
              ))}
            </div>
          </section>

          <section style={card}>
            <h2 style={h2}>{tr('hourlyTitle')}</h2>
            <div role="img" aria-label={tr('hourlyTitle')} style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 120 }}>
              {data.byHour.map((v, h) => (
                <div key={h} title={tr('hourRange', { h: num(h), n: num(v) })} style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', height: '100%' }}>
                  <div style={{ height: `${Math.round((v / maxHour) * 100)}%`, background: 'var(--accent)', borderRadius: 3, minHeight: v ? 3 : 0 }} />
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--muted)', fontSize: 11, marginTop: 4 }} aria-hidden>
              <span>{num(0)}</span><span>{num(12)}</span><span>{num(23)}</span>
            </div>
          </section>

          <section style={card}>
            <h2 style={h2}>{tr('wrappedSourcesTitle')}</h2>
            <div style={{ display: 'grid', gap: 6 }}>
              {data.topSources.map((s) => (
                <div key={s.name} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ direction: 'ltr' }}>{s.name}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('playsCount', { n: num(s.count) })}</span>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {!token && <p style={card}>{tr('wrappedNeedsLogin')}</p>}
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
