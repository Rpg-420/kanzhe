'use client';

/**
 * Public user profile — opt-in activity, public playlists, follow.
 * The API only returns likes/plays for accounts that opted in via
 * `User.showActivity`; everything here renders what the server actually sent.
 * A 404 (no such user, or not public) renders a real message, not a spinner.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LocaleToggle, useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';
import { api } from '../../api';
import { storageGet } from '../../storage';

interface PublicUser {
  id: string;
  displayName: string;
  joinedAt: string;
  showActivity: boolean;
  counts: { followers: number; following: number; publicPlaylists: number };
}

interface PublicPlaylistItem {
  position: number;
  track: { id: string; title: string; artistName: string; coverUrl: string | null };
}

interface PublicPlaylist {
  id: string;
  title: string;
  isPublic: boolean;
  items: PublicPlaylistItem[];
  _count?: { items: number };
}

interface PublicActivity {
  windowDays: number;
  topTracks: Array<{ track: { id: string; title: string; artistName: string; coverUrl: string | null; streamUrl?: string; duration?: number }; plays: number }>;
  topArtists: Array<{ name: string; plays: number }>;
}

interface PublicProfileData {
  user: PublicUser;
  playlists: PublicPlaylist[];
  activity: PublicActivity | null;
  isFollowing: boolean;
  isMe: boolean;
}

interface MinimalTrack {
  id: string;
  streamUrl?: string;
  duration?: number;
  title?: string;
  artistName?: string;
  coverUrl?: string | null;
}

export default function UserProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const player = usePlayer();
  const { t: tr, num } = useLocale();
  const [id, setId] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [following, setFollowing] = useState(false);
  const [msg, setMsg] = useState('');

  const { data, status, error, retry } = useResource<PublicProfileData>(
    id ? `/users/${encodeURIComponent(id)}` : null,
  );

  useEffect(() => { params.then((p) => setId(p.id)); }, [params]);

  useEffect(() => { setToken(storageGet('jm_token')); }, []);

  // The follow button starts from whatever the server said about this viewer.
  const isFollowing = data?.isFollowing;
  useEffect(() => { setFollowing(Boolean(isFollowing)); }, [isFollowing]);

  const toggleFollow = async () => {
    if (!data) return;
    if (!token) { setMsg(tr('followNeedsLogin')); return; }
    const res = following ? await api.del(`/users/${data.user.id}/follow`) : await api.post(`/users/${data.user.id}/follow`);
    if (res.ok) setFollowing(!following);
    else setMsg(res.error ?? tr('msgGenericError'));
  };

  const playTrack = (t: MinimalTrack) => {
    if (!t.id) return;
    const track = { ...t, streamUrl: t.streamUrl ?? '', duration: t.duration ?? 0 } as never;
    const list = data?.activity?.topTracks
      ?.map((x) => x.track)
      .filter((x) => x.id)
      .map((x) => ({ ...x, streamUrl: x.streamUrl ?? '', duration: x.duration ?? 0 }) as never) ?? [];
    player.playTrack(track as never, list.length ? list : [track as never]);
  };

  const playPlaylist = (playlist: PublicPlaylist) => {
    // Start at the first item, but keep the whole public playlist as the queue.
    const queue = playlist.items
      .map((item) => item.track)
      .filter((track) => Boolean(track?.id))
      .map((track) => ({ ...track, streamUrl: '', duration: 0 }) as never);
    if (!queue[0]) return;
    player.playTrack(queue[0], queue);
  };

  const header = (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
      <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
      <LocaleToggle />
    </div>
  );

  return (
    <main id="main" style={wrap}>
      {header}
      {status === 'loading' && <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>}
      {status !== 'ok' && status !== 'loading' && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}
      {status === 'ok' && data && (
        <>
          <header style={hero}>
            <div>
              <h1 style={{ margin: 0, fontSize: 30 }}>{data.user.displayName}</h1>
              <p style={{ color: 'var(--muted)', margin: '6px 0' }}>{tr('userJoined')}</p>
              <p style={{ color: 'var(--muted)', margin: '0 0 12px', fontSize: 13 }}>
                {tr('colFollowers')}: {num(data.user.counts.followers)} · {tr('colFollowing')}: {num(data.user.counts.following)} · {tr('playlists')}: {num(data.user.counts.publicPlaylists)}
              </p>
              {token ? (
                <button
                  onClick={() => void toggleFollow()}
                  aria-pressed={following}
                  style={following ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btn}
                >
                  {following ? tr('followed') : tr('followCta')}
                </button>
              ) : (
                <Link href="/" style={{ ...btnGhost, textAlign: 'center' }}>{tr('followNeedsLogin')}</Link>
              )}
            </div>
          </header>
          {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}

          {data.playlists.length > 0 ? (
            <section style={card}>
              <h2 style={h2}>{tr('playlists')}</h2>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
                {data.playlists.map((p) => (
                  <li key={p.id} style={{ ...row, background: 'var(--card)' }}>
                    <button onClick={() => void playPlaylist(p)} disabled={p.items.length === 0} style={{ ...inlineBtn, flex: 1, justifyContent: 'flex-start', opacity: p.items.length ? 1 : 0.5 }}>
                      <span style={{ fontWeight: 600 }}>{p.title}</span>
                      <span style={{ color: 'var(--muted)', fontSize: 13 }}>{num(p._count?.items ?? p.items.length)} {tr('analyticsTracks')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <p style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('userNoPlaylists')}</p>
          )}

          {data.user.showActivity && data.activity ? (
            <section style={card}>
              <h2 style={h2}>{tr('topTracks')}</h2>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
                {data.activity.topTracks.map((t) => (
                  <li key={t.track.id} style={row}>
                    <button onClick={() => void playTrack(t.track)} style={{ ...inlineBtn, flex: 1, justifyContent: 'flex-start' }}>
                      <span style={{ fontWeight: 600 }}>{t.track.title}</span>
                      <span style={{ color: 'var(--muted)', fontSize: 13 }}>{t.track.artistName}</span>
                    </button>
                    <span style={{ color: 'var(--muted)', fontSize: 13 }}>{num(t.plays)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <p style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('userNoActivity')}</p>
          )}
        </>
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 760, marginInline: 'auto', padding: '36px 20px 120px' };
const hero: React.CSSProperties = { display: 'flex', gap: 18, alignItems: 'center', margin: '18px 0 24px' };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px', marginBottom: 16 };
const h2: React.CSSProperties = { fontSize: 17, margin: '0 0 10px' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '8px 18px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 14px', cursor: 'pointer', fontFamily: 'inherit' };
const row: React.CSSProperties = { display: 'flex', gap: 10, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const inlineBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, fontFamily: 'inherit' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
