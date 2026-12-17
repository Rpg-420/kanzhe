'use client';

/**
 * Personal Wrapped — a year of the listener's real PlayEvents, aggregated.
 * Nothing here is simulated: if there are no plays, it says so.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LocaleToggle, useLocale } from '../i18n';
import { ResourceMessage } from '../resource-state';
import { useResource } from '../use-resource';
import { jalaliYearOfTehran } from '@jamiomusic/core';
import { openAuthHome, storageGet } from '../storage';
import { btnSolid, btnGhost as btnGhostToken, headerRow as headerRowToken, pageWrap, surface } from '@jamiomusic/ui';
import { StoryCardModal } from './StoryCanvas';
import { IconImage } from '../components/Icons';

/** `publicTrack` carries the artist id and the track slug. Artist links use
 * only the artist id; the slug identifies the track, not its artist. */
interface TopTrack {
  id: string;
  title: string;
  artistName: string;
  artistId?: string | null;
  slug?: string | null;
  coverUrl: string | null;
  plays: number;
}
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
  const [authReady, setAuthReady] = useState(false);
  const [showStory, setShowStory] = useState(false);
  // The Jalali year depends on the current clock. Computing it during render
  // would make the server and the browser disagree across a year boundary (and
  // whenever their clocks/timezones differ), so set it after hydration.
  const [currentYear, setCurrentYear] = useState<number | null>(null);
  const [year, setYear] = useState<number | null>(null);

  // Year is part of the path, so switching the year chip is a new request.
  const { data, status, error, retry } = useResource<Wrapped>(
    token && year !== null ? `/me/wrapped?year=${year}` : null,
  );

  useEffect(() => {
    const now = jalaliYearOfTehran(new Date());
    setCurrentYear(now);
    setYear(now);
  }, []);

  useEffect(() => {
    const sync = () => {
      setToken(storageGet('jm_token'));
      setAuthReady(true);
    };
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  const chooseYear = (y: number) => {
    setYear(y);
  };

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

      {currentYear !== null && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          {[currentYear, currentYear - 1, currentYear - 2].map((y) => (
            <button key={y} onClick={() => chooseYear(y)} aria-pressed={y === year} style={y === year ? btn : btnGhost}>{num(y)}</button>
          ))}
        </div>
      )}

      {!authReady && (
        <div style={{ ...card, display: 'grid', gap: 10 }} role="status" aria-live="polite">
          <div className="jm-skeleton" style={{ height: 28, width: '40%' }} />
          <div className="jm-skeleton" style={{ height: 72 }} />
          <div className="jm-skeleton" style={{ height: 140 }} />
        </div>
      )}
      {status === 'loading' && (
        <div style={{ ...card, display: 'grid', gap: 10 }} role="status" aria-live="polite">
          <div className="jm-skeleton" style={{ height: 24, width: '35%' }} />
          <div className="jm-skeleton" style={{ height: 72 }} />
          <div className="jm-skeleton" style={{ height: 140 }} />
        </div>
      )}
      <ResourceMessage
        status={status}
        error={error}
        retry={retry}
        messages={{ unauthorized: 'wrappedNeedsLogin', error: 'wrappedLoadFailed' }}
      />

      {status === 'ok' && data && data.totals.plays === 0 && (
        <p style={card}>{tr('wrappedEmpty')}</p>
      )}

      {status === 'ok' && data && data.totals.plays > 0 && (
        <>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 16 }}>
            <button
              type="button"
              style={{ ...btn, display: 'inline-flex', alignItems: 'center', gap: 8 }}
              onClick={() => setShowStory(true)}
            >
              <IconImage size={16} />
              <span>{tr('downloadStoryCard')}</span>
            </button>
          </div>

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
              {data.topTracks.map((track, i) => {
                // Only an artist id identifies an artist route. The track slug
                // belongs to this track and must never become an artist link.
                const artistHref = track.artistId ? `/artist/${encodeURIComponent(track.artistId)}` : null;
                const label = <>{track.title} — <span style={{ color: 'var(--muted)' }}>{track.artistName}</span></>;
                return (
                  <li key={track.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <b style={{ color: 'var(--accent)' }}>{num(i + 1)}</b>
                    {artistHref ? (
                      <Link href={artistHref} style={{ flex: 1, color: 'inherit', textDecoration: 'none' }}>{label}</Link>
                    ) : (
                      <span style={{ flex: 1 }}>{label}</span>
                    )}
                    <span style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('playsCount', { n: num(track.plays) })}</span>
                  </li>
                );
              })}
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

      {authReady && !token && (
        <div style={{ ...card, display: 'grid', gap: 12, justifyItems: 'start' }}>
          <p style={{ margin: 0 }}>{tr('wrappedNeedsLogin')}</p>
          <button type="button" onClick={openAuthHome} style={btn}>
            {tr('login')}
          </button>
        </div>
      )}

      {showStory && data && (
        <StoryCardModal
          data={{
            year: data.year,
            totals: data.totals,
            topTracks: data.topTracks,
            topArtists: data.topArtists,
          }}
          onClose={() => setShowStory(false)}
        />
      )}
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

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 760, padding: '36px 20px' };
const headerRow: React.CSSProperties = { ...headerRowToken, marginBottom: 20 };
const card: React.CSSProperties = { ...surface, marginBottom: 16 };
const h2: React.CSSProperties = { fontSize: 17, margin: '0 0 12px' };
const statGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 };
const btn: React.CSSProperties = { ...btnSolid, padding: '8px 16px' };
const btnGhost: React.CSSProperties = btnGhostToken;
