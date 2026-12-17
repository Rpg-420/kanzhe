'use client';

/**
 * Public user profile — opt-in activity, public playlists, follow.
 * The API only returns likes/plays for accounts that opted in via
 * `User.showActivity`; everything here renders what the server actually sent.
 * A 404 (no such user, or not public) renders a real message, not a spinner.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { btnGhost as btnGhostToken, btnSolid, sectionTitle, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../../i18n';
import { toPlayerTrack, usePlayer } from '../../player';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';
import { api } from '../../api';
import { storageGet } from '../../storage';
import { EqualizerBars, IconCheck, IconList, IconMedal, IconPlay, IconRadio, IconSparkles } from '../../components/Icons';
import Image from 'next/image';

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

interface ListenerBadge {
  id: string;
  icon: string;
  title: string;
  description: string;
  unlocked: boolean;
  progress: number;
  target: number;
}

interface PublicProfileData {
  user: PublicUser;
  playlists: PublicPlaylist[];
  activity: PublicActivity | null;
  badges?: ListenerBadge[];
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
  const { locale, t: tr, num, date } = useLocale();
  const [id, setId] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [following, setFollowing] = useState(false);
  const [blending, setBlending] = useState(false);
  const [blendResult, setBlendResult] = useState<{ id: string; title: string; match: number } | null>(null);
  const [msg, setMsg] = useState('');

  const { data, status, error, retry } = useResource<PublicProfileData>(
    id ? `/users/${encodeURIComponent(id)}` : null,
  );

  useEffect(() => { params.then((p) => setId(p.id)); }, [params]);

  useEffect(() => {
    const sync = () => {
      setToken(storageGet('jm_token'));
      setAuthReady(true);
    };
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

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

  const createBlend = async () => {
    if (!data) return;
    if (!token) { setMsg(tr('followNeedsLogin')); return; }
    setBlending(true);
    setMsg('');
    const res = await api.post<{ playlist: { id: string; title: string }; tasteMatchPercent: number }>(
      '/playlists/blend',
      { targetUserId: data.user.id },
    );
    setBlending(false);
    if (res.ok && res.data) {
      setBlendResult({
        id: res.data.playlist.id,
        title: res.data.playlist.title,
        match: res.data.tasteMatchPercent,
      });
    } else {
      setMsg(res.error ?? tr('msgGenericError'));
    }
  };

  const playTrack = (t: MinimalTrack) => {
    if (!t.id) return;
    const track = toPlayerTrack(t);
    const list = data?.activity?.topTracks
      ?.map((x) => x.track)
      .filter((x) => x.id)
      .map(toPlayerTrack) ?? [];
    player.playTrack(track, list.length ? list : [track]);
  };

  const playPlaylist = (playlist: PublicPlaylist) => {
    // Start at the first item, but keep the whole public playlist as the queue.
    const queue = playlist.items
      .map((item) => item.track)
      .filter((track) => Boolean(track?.id))
      .map(toPlayerTrack);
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
    <main id="main" className="jm-page">
      {header}
      {status === 'loading' && (
        <div style={{ display: 'grid', gap: 10, marginTop: 14 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 110, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      )}
      {status !== 'ok' && status !== 'loading' && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}
      {status === 'ok' && data && (
        <>
          <header className="jm-detail" style={{ alignItems: 'center' }}>
            <div style={{ width: 96, height: 96, borderRadius: 999, background: 'var(--accent)', color: 'var(--on-accent)', display: 'grid', placeItems: 'center', fontSize: 34, fontWeight: 900, flexShrink: 0 }}>
              {(data.user.displayName || 'U').slice(0, 1).toUpperCase()}
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: 30 }}>{data.user.displayName}</h1>
              <p style={{ color: 'var(--muted)', margin: '6px 0' }}>
                {tr('userJoined')}: {data.user.joinedAt ? date(data.user.joinedAt) : '-'}
              </p>
              <p style={{ color: 'var(--muted)', margin: '0 0 12px', fontSize: 13 }}>
                {tr('colFollowers')}: {num(data.user.counts.followers)} · {tr('colFollowing')}: {num(data.user.counts.following)} · {tr('playlists')}: {num(data.user.counts.publicPlaylists)}
              </p>
              {!authReady ? null : token ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {!data.isMe && (
                    <button
                      onClick={() => void toggleFollow()}
                      aria-pressed={following}
                      style={following ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btn}
                    >
                      {following ? tr('followed') : tr('followCta')}
                    </button>
                  )}
                  {!data.isMe && (
                    <button
                      onClick={() => void createBlend()}
                      disabled={blending}
                      style={btnGhost}
                      title={locale === 'fa' ? 'ایجاد پلی‌لیست مشترک ۵۰-۵۰ با این کاربر' : 'Create a 50-50 blend playlist with this listener'}
                    >
                      {blending ? tr('loading') : (<><IconSparkles size={16} /> {locale === 'fa' ? 'میکس مشترک (Blend)' : 'Blend playlist'}</>)}
                    </button>
                  )}
                  <Link href={`/radio/${encodeURIComponent(data.user.id)}`} style={btnGhost}>
                    <IconRadio size={16} /> {locale === 'fa' ? 'رادیوی شخصی' : 'Personal radio'}
                  </Link>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {!data.isMe && <Link href="/" style={{ ...btnGhost, textAlign: 'center' }}>{tr('followNeedsLogin')}</Link>}
                  <Link href={`/radio/${encodeURIComponent(data.user.id)}`} style={btnGhost}>
                    <IconRadio size={16} /> {locale === 'fa' ? 'رادیوی شخصی' : 'Personal radio'}
                  </Link>
                </div>
              )}
            </div>
          </header>
          {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}

          {blendResult && (
            <div style={{ ...card, background: 'var(--accent-soft)', border: '1px solid var(--accent)', margin: '14px 0' }}>
              <div style={{ fontWeight: 700, color: 'var(--accent)', fontSize: 16 }}>
                {locale === 'fa'
                  ? `میکس مشترک ساخته شد! (${num(blendResult.match)}٪ تشابه سلیقه موسیقی)`
                  : `Blend playlist created! (${num(blendResult.match)}% taste match)`}
              </div>
              <div style={{ margin: '6px 0 12px', fontSize: 13, color: 'var(--muted)' }}>
                {blendResult.title}
              </div>
              <Link href={`/playlist/${blendResult.id}`} style={btn}>
                {locale === 'fa' ? 'مشاهده و پخش پلی‌لیست مشترک ←' : 'Open and play the blend playlist →'}
              </Link>
            </div>
          )}

          {data.badges && data.badges.length > 0 && (
            <section style={card}>
              <h2 style={h2}><IconMedal size={18} /> نشان‌ها و دستاوردهای شنیداری</h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
                {data.badges.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      border: b.unlocked ? '1px solid var(--accent)' : '1px solid var(--border)',
                      borderRadius: 10,
                      padding: '10px 12px',
                      opacity: b.unlocked ? 1 : 0.6,
                      background: b.unlocked ? 'var(--accent-soft)' : 'transparent',
                    }}
                  >
                    <div style={{ fontSize: 22 }}>{b.icon}</div>
                    <div style={{ fontWeight: 700, marginTop: 4 }}>{b.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{b.description}</div>
                    <div style={{ fontSize: 11, color: b.unlocked ? 'var(--accent)' : 'var(--muted)', marginTop: 6 }}>
                      {b.unlocked ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <IconCheck size={13} /> {locale === 'fa' ? 'باز شده' : 'Unlocked'}
                        </span>
                      ) : `${num(b.progress)} / ${num(b.target)}`}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {data.playlists.length > 0 ? (
            <section style={card}>
              <h2 style={h2}>{tr('playlists')}</h2>
              <ul className="jm-list">
                {data.playlists.map((p) => (
                  <li key={p.id} className="jm-row">
                    <span className="jm-lib-art"><IconList size={20} /></span>
                    <button
                      type="button"
                      onClick={() => void playPlaylist(p)}
                      disabled={p.items.length === 0}
                      aria-label={`${tr('playAll')}: ${p.title}`}
                      style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', padding: 0 }}
                    >
                      <span className="jm-row-title">{p.title}</span>
                      <span className="jm-row-sub">{num(p._count?.items ?? p.items.length)} {tr('analyticsTracks')}</span>
                    </button>
                    <Link href={`/playlist/${p.id}`} className="jm-ctl">{tr('viewAction')}</Link>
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
              <ul className="jm-list">
                {data.activity.topTracks.map((t) => {
                  const active = player.current?.id === t.track.id;
                  return (
                    <li key={t.track.id} className="jm-row" data-active={active ? 'true' : undefined}>
                      <Image src={t.track.coverUrl ?? '/icon.svg'} alt="" width={44} height={44} unoptimized className="jm-row-art" />
                      <button
                        type="button"
                        onClick={() => void playTrack(t.track)}
                        aria-label={active ? tr('nowPlaying') : `${tr('play')}: ${t.track.title}`}
                        style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', padding: 0 }}
                      >
                        <span className="jm-row-title">
                          <span>{t.track.title}</span>
                          {active && <EqualizerBars active={player.state.playing} />}
                        </span>
                        <span className="jm-row-sub">{t.track.artistName}</span>
                      </button>
                      <span className="jm-row-plays">{tr('playsCount', { n: num(t.plays) })}</span>
                      <button
                        type="button"
                        className="jm-ctl jm-ctl-icon"
                        aria-label={active ? tr('nowPlaying') : `${tr('play')}: ${t.track.title}`}
                        onClick={() => void playTrack(t.track)}
                      >
                        <IconPlay size={16} />
                      </button>
                    </li>
                  );
                })}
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

const card: React.CSSProperties = { ...surface, marginBottom: 16 };
const h2: React.CSSProperties = { ...sectionTitle, fontSize: 17 };
const btn: React.CSSProperties = { ...btnSolid, padding: '8px 18px' };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '7px 14px' };
const msgStyle: React.CSSProperties = { color: 'var(--accent-text)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
