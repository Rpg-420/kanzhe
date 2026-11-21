'use client';

/**
 * Activity feed — public playlists from followed users plus likes/plays from
 * the people who opted in. Everything comes from real tables via the API.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LocaleToggle, useLocale } from '../i18n';
import { usePlayer } from '../player';
import { ResourceMessage } from '../resource-state';
import { useResource } from '../use-resource';
import { storageGet } from '../storage';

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

  const { data, status, error, retry } = useResource<FeedData>(token ? '/feed' : null);

  useEffect(() => { setToken(storageGet('jm_token')); }, []);

  const play = (track: FeedTrack) => {
    const t = { ...track, streamUrl: '', duration: track.duration ?? 0 } as never;
    player.playTrack(t, [t]);
  };

  if (!token) {
    return (
      <main id="main" style={wrap}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
          <LocaleToggle />
        </div>
        <p style={{ color: 'var(--muted)' }}>{tr('feedNeedsLogin')}</p>
      </main>
    );
  }

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        <LocaleToggle />
      </div>
      <h1 style={{ fontSize: 26, margin: '18px 0 16px' }}>{tr('feedTitle')}</h1>
      {status === 'loading' ? (
        <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>
      ) : status === 'ok' && (!data || data.items.length === 0) ? (
        <p style={{ color: 'var(--muted)' }}>{tr('feedEmpty')}</p>
      ) : status === 'ok' && data ? (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
          {data.items.map((item, i) => (
            <li key={`${item.type}-${item.user.id}-${item.at}-${i}`} style={card}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span style={{ ...badge, background: 'var(--card)', border: '1px solid var(--border)' }}>{item.type === 'playlist' ? tr('playlists') : item.type === 'like' ? tr('likeTitle') : tr('recentPlays')}</span>
                <div style={{ flex: 1 }}>
                  {item.type === 'playlist' && item.playlist ? (
                    <>
                      <b>{item.playlist.title}</b>
                      <span style={{ color: 'var(--muted)' }}> — {item.user.displayName}</span>
                      <div style={{ color: 'var(--muted)', fontSize: 12, marginTop: 2 }}>{tr('addedToPlaylist')} · {num(item.playlist.trackCount)} {tr('analyticsTracks')}</div>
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
      ) : null}
      {status === 'ok' && data && <p style={footnote}>{data.following} {tr('following')}</p>}
      {status !== 'ok' && status !== 'loading' && status !== 'idle' && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 760, marginInline: 'auto', padding: '36px 20px 120px' };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', marginBottom: 10 };
const badge: React.CSSProperties = { fontSize: 11, padding: '3px 8px', borderRadius: 999, color: 'var(--fg)', whiteSpace: 'nowrap' };
const inlineBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, fontFamily: 'inherit' };
const footnote: React.CSSProperties = { color: 'var(--muted)', fontSize: 12, marginTop: 12 };
