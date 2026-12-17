'use client';

/**
 * Activity feed — public playlists from followed users plus likes/plays from
 * the people who opted in. Everything comes from real tables via the API.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { pageWrap, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../i18n';
import { toPlayerTrack, usePlayer } from '../player';
import { ResourceMessage } from '../resource-state';
import { useResource } from '../use-resource';
import { storageGet } from '../storage';
import { IconPlay } from '../components/Icons';

interface FeedTrack {
  id: string;
  title: string;
  artistName: string;
  coverUrl: string | null;
  duration?: number;
}

interface FeedItem {
  type: 'playlist' | 'like' | 'play';
  at: string;
  user: { id: string; displayName: string };
  playlist?: { id: string; title: string; description?: string | null; coverUrl: string | null; trackCount: number; preview: FeedTrack | null };
  track?: FeedTrack;
}

interface FeedData { items: FeedItem[]; following: number; }

export default function FeedPage() {
  const player = usePlayer();
  const { t: tr, num, dateTime } = useLocale();
  const [token, setToken] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const { data, status, error, retry } = useResource<FeedData>(token ? '/feed' : null);

  useEffect(() => {
    const sync = () => {
      setToken(storageGet('jm_token'));
      setAuthReady(true);
    };
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  const play = (track: FeedTrack) => {
    const t = toPlayerTrack(track);
    player.playTrack(t, [t]);
  };

  if (!authReady) {
    return (
      <main id="main" style={wrap}>
        <header className="jm-page-head">
          <h1 className="jm-page-title">{tr('feedTitle')}</h1>
          <span className="jm-page-actions">
            <LocaleToggle />
            <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
          </span>
        </header>
        <div style={{ display: 'grid', gap: 10 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 84 }} />
          <div className="jm-skeleton" style={{ height: 84 }} />
        </div>
      </main>
    );
  }

  if (!token) {
    return (
      <main id="main" style={wrap}>
        <header className="jm-page-head">
          <h1 className="jm-page-title">{tr('feedTitle')}</h1>
          <span className="jm-page-actions">
            <LocaleToggle />
            <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
          </span>
        </header>
        <div className="jm-empty">
          <strong>{tr('feedNeedsLogin')}</strong>
          <p>پس از ورود، فعالیت شنونده‌هایی که دنبال می‌کنی این‌جا می‌آید.</p>
        </div>
      </main>
    );
  }

  return (
    <main id="main" style={wrap}>
      <header className="jm-page-head">
        <div>
          <h1 className="jm-page-title">{tr('feedTitle')}</h1>
          <p className="jm-page-sub">{tr('following')} · {tr('recentPlays')}</p>
        </div>
        <span className="jm-page-actions">
          <LocaleToggle />
          <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
        </span>
      </header>
      {status === 'loading' ? (
        <div style={{ display: 'grid', gap: 10 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 84 }} />
          <div className="jm-skeleton" style={{ height: 84 }} />
          <div className="jm-skeleton" style={{ height: 84 }} />
        </div>
      ) : status === 'ok' && (!data || data.items.length === 0) ? (
        <div className="jm-empty">
          <strong>{tr('feedEmpty')}</strong>
          <p>با دنبال کردن شنونده‌ها و سلیقه‌هایشان، این جا پر می‌شود.</p>
        </div>
      ) : status === 'ok' && data ? (
        <>
        <div className="jm-section-head">
          <h2>تازه‌ها</h2>
          <span className="jm-section-count">{num(data.items.length)} رویداد</span>
        </div>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
          {data.items.map((item, i) => (
            <li key={`${item.type}-${item.user.id}-${item.at}-${i}`} className="jm-magic-card" style={card}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span className="jm-hero-badge">{item.type === 'playlist' ? tr('playlists') : item.type === 'like' ? tr('likeTitle') : tr('recentPlays')}</span>
                <div style={{ flex: 1 }}>
                  {item.type === 'playlist' && item.playlist ? (
                    <>
                      <Link href={`/playlist/${encodeURIComponent(item.playlist.id)}`} style={{ fontWeight: 700, color: 'var(--fg)', textDecoration: 'none' }}>
                        {item.playlist.title}
                      </Link>
                      <span style={{ color: 'var(--muted)' }}> · {item.user.displayName}</span>
                      <div style={{ color: 'var(--muted)', fontSize: 12, marginTop: 2 }}>
                        {tr('addedToPlaylist')} · {num(item.playlist.trackCount)} {tr('analyticsTracks')} · {dateTime(item.at)}
                      </div>
                      {item.playlist.preview && (
                        <button
                          type="button"
                          onClick={() => void play(item.playlist!.preview!)}
                          style={{ ...inlineBtn, marginTop: 6 }}
                          aria-label={`${tr('play')}: ${item.playlist.preview.title}`}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                            <IconPlay size={13} /> {item.playlist.preview.title}
                          </span>
                          <span style={{ color: 'var(--muted)', fontSize: 12 }}>{item.playlist.preview.artistName}</span>
                        </button>
                      )}
                    </>
                  ) : item.track ? (
                    <>
                      <button onClick={() => void play(item.track!)} style={{ ...inlineBtn, flex: 1, justifyContent: 'flex-start', background: 'none', border: 'none', color: 'var(--fg)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, fontFamily: 'inherit' }}>
                        <span style={{ fontWeight: 600 }}>{item.track.title}</span>
                        <span style={{ color: 'var(--muted)', fontSize: 13 }}>{item.track.artistName}</span>
                      </button>
                      <span style={{ color: 'var(--muted)', fontSize: 12 }}>{item.user.displayName} · {dateTime(item.at)}</span>
                    </>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
        </>
      ) : null}
      {status === 'ok' && data && <p style={footnote}>{tr('following')}: {num(data.following)}</p>}
      {status !== 'ok' && status !== 'loading' && status !== 'idle' && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 760, padding: '36px 20px 120px' };
const card: React.CSSProperties = { ...surface, padding: '14px 16px', marginBottom: 10 };
const inlineBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, fontFamily: 'inherit' };
const footnote: React.CSSProperties = { color: 'var(--muted)', fontSize: 12, marginTop: 12 };
