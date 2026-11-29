'use client';

/**
 * Artist page — avatar, all tracks, follow button, inline play, sorting & pagination.
 *
 * The route param may be a slug or an id, so the load tries both; a 404 on both
 * is a real "not found" screen now instead of an endless "loading…".
 */
import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration, type Track } from '@jamiomusic/core';
import { btnSolid, btnGhost as btnGhostToken, pageWrap, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';
import { api } from '../../api';
import { storageGet } from '../../storage';

interface SimilarArtist {
  id: string;
  name: string;
  slug: string;
  avatarUrl: string | null;
  verified?: boolean;
  _count?: { tracks: number };
}

interface ArtistData {
  artist: {
    id: string;
    name: string;
    avatarUrl: string | null;
    bio?: string | null;
    bannerUrl?: string | null;
    verified?: boolean;
    totalTracks?: number;
  };
  tracks: Track[];
  similarArtists?: SimilarArtist[];
  total?: number;
}

export default function ArtistPage({ params }: { params: Promise<{ slug: string }> }) {
  const player = usePlayer();
  const { locale, t: tr, num } = useLocale();
  const currentId = player.current?.id;
  const [slug, setSlug] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [following, setFollowing] = useState(false);
  const [msg, setMsg] = useState('');
  const [sort, setSort] = useState<'recent' | 'title'>('recent');
  const [extraTracks, setExtraTracks] = useState<Track[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);

  const { data, status, error, retry } = useResource<ArtistData>(
    slug ? [`/artists/by-slug/${encodeURIComponent(slug)}?sort=${sort}`, `/artists/by-id/${encodeURIComponent(slug)}?sort=${sort}`] : null,
  );

  useEffect(() => { setToken(storageGet('jm_token')); }, []);
  useEffect(() => { params.then((p) => setSlug(p.slug)); }, [params]);
  useEffect(() => { setExtraTracks([]); }, [slug, sort]);

  const allTracks = [...(data?.tracks ?? []), ...extraTracks];
  const totalCount = data?.total ?? data?.artist.totalTracks ?? allTracks.length;

  // Group artist tracks by albumTitle for the Discography shelf
  const artistAlbums = Array.from(
    allTracks.reduce((map, t) => {
      if (!t.albumTitle) return map;
      const existing = map.get(t.albumTitle);
      if (existing) {
        existing.count += 1;
        if (!existing.coverUrl && t.coverUrl) existing.coverUrl = t.coverUrl;
      } else {
        map.set(t.albumTitle, {
          title: t.albumTitle,
          coverUrl: t.coverUrl ?? null,
          releaseYear: t.releaseYear ?? null,
          count: 1,
        });
      }
      return map;
    }, new Map<string, { title: string; coverUrl: string | null; releaseYear: number | null; count: number }>()).values(),
  );

  // Follow state belongs to whichever artist actually loaded.
  const artistId = data?.artist.id;
  useEffect(() => {
    if (!token || !artistId) return;
    let cancelled = false;
    void api.get<{ artists?: { id: string }[] }>('/follows').then((res) => {
      if (cancelled || !res.ok || !res.data) return;
      setFollowing((res.data.artists ?? []).some((a) => a.id === artistId));
    });
    return () => { cancelled = true; };
  }, [token, artistId]);

  const toggleFollow = async () => {
    if (!data) return;
    if (!token) { setMsg(tr('followNeedsLogin')); return; }
    const res = following
      ? await api.del(`/artists/${data.artist.id}/follow`)
      : await api.post(`/artists/${data.artist.id}/follow`);
    if (res.ok) {
      setFollowing(!following);
      setMsg(following ? tr('artistUnfollowed') : tr('artistFollowedToast'));
    } else {
      setMsg(res.error ?? tr('msgGenericError'));
    }
  };

  const play = (track: Track) => {
    if (allTracks.length === 0) return;
    player.playTrack(track, allTracks);
  };

  const playAll = () => {
    if (allTracks.length === 0) return;
    player.playTrack(allTracks[0], allTracks);
  };

  const loadMore = async () => {
    if (!slug || loadingMore) return;
    setLoadingMore(true);
    const offset = allTracks.length;
    const res = await api.get<ArtistData>(`/artists/by-slug/${encodeURIComponent(slug)}?sort=${sort}&offset=${offset}&limit=60`);
    setLoadingMore(false);
    if (res.ok && res.data?.tracks?.length) {
      setExtraTracks((prev) => [...prev, ...res.data!.tracks]);
    }
  };

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        <LocaleToggle />
      </div>
      {data && (
        <header
          style={{
            ...hero,
            ...(data.artist.bannerUrl
              ? {
                  backgroundImage: `linear-gradient(180deg, rgba(11,13,16,0.55), var(--bg)), url(${data.artist.bannerUrl})`,
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                  padding: 20,
                  borderRadius: 16,
                }
              : {}),
          }}
        >
          {/* Arbitrary avatar hosts; `unoptimized` keeps the original URL. */}
          <Image src={data.artist.avatarUrl ?? '/icon.svg'} alt="" width={96} height={96} unoptimized loading="lazy" style={{ borderRadius: 20, objectFit: 'cover', background: 'var(--border)' }} />
          <div>
            <h1 style={{ margin: 0, fontSize: 30, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>{data.artist.name}</span>
              {data.artist.verified && (
                <span style={{ fontSize: 12, background: 'var(--accent)', color: 'var(--on-accent)', padding: '2px 8px', borderRadius: 999 }}>
                  ✓ تاییدشده
                </span>
              )}
            </h1>
            {data.artist.bio && (
              <p style={{ color: 'var(--fg)', opacity: 0.85, fontSize: 14, margin: '8px 0 4px', maxWidth: 560, lineHeight: 1.6 }}>
                {data.artist.bio}
              </p>
            )}
            <p style={{ color: 'var(--muted)', margin: '6px 0' }}>{tr('artistTrackCount', { n: num(totalCount) })}</p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
              <button
                onClick={playAll}
                disabled={allTracks.length === 0}
                style={btn}
              >
                ▶ {tr('playAll')}
              </button>
              <button
                onClick={toggleFollow}
                aria-pressed={following}
                style={following ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}
              >
                {following ? tr('followed') : `⭐ ${tr('followCta')}`}
              </button>
            </div>
          </div>
        </header>
      )}
      {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}

      {data && (
        <>
          {artistAlbums.length > 0 && (
            <section style={{ ...surface, marginBottom: 20 }}>
              <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>آلبوم‌ها ({num(artistAlbums.length)})</h2>
              <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 6 }}>
                {artistAlbums.map((alb) => (
                  <Link
                    key={alb.title}
                    href={`/album?title=${encodeURIComponent(alb.title)}&artist=${encodeURIComponent(data.artist.name)}`}
                    style={{ minWidth: 130, textDecoration: 'none', color: 'inherit' }}
                  >
                    <Image
                      src={alb.coverUrl ?? '/icon.svg'}
                      alt=""
                      width={130}
                      height={130}
                      unoptimized
                      style={{ borderRadius: 10, objectFit: 'cover', background: 'var(--border)' }}
                    />
                    <div style={{ fontSize: 13, fontWeight: 600, marginTop: 4, maxWidth: 130, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {alb.title}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {num(alb.count)} قطعه{alb.releaseYear ? ` · ${num(alb.releaseYear)}` : ''}
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginBottom: 12 }}>
            <button
              onClick={() => setSort('recent')}
              style={sort === 'recent' ? { ...btnGhost, borderColor: 'var(--accent)', color: 'var(--accent)' } : btnGhost}
            >
              {tr('sortRecent')}
            </button>
            <button
              onClick={() => setSort('title')}
              style={sort === 'title' ? { ...btnGhost, borderColor: 'var(--accent)', color: 'var(--accent)' } : btnGhost}
            >
              {tr('sortTitle')}
            </button>
          </div>

          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
            {allTracks.map((track) => (
              <li key={track.id} style={{ ...row, background: currentId === track.id ? 'var(--card)' : undefined }}>
                <button onClick={() => play(track)} style={{ ...inlineBtn, flex: 1, justifyContent: 'flex-start' }}>
                  <span style={{ fontWeight: 600 }}>{track.title}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                    {track.albumTitle ? `${track.albumTitle} · ` : ''}
                    {num(track.qualityBitrate)} kbps
                    {track.duration ? <> · <span dir="ltr">{formatDuration(track.duration, locale)}</span></> : ''}
                  </span>
                </button>
                <Link href={`/track/${encodeURIComponent(track.id)}`} style={{ ...btnGhost, fontSize: 12, padding: '4px 10px' }}>
                  جزئیات
                </Link>
              </li>
            ))}
            {allTracks.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('artistNoTracks')}</li>}
          </ul>

          {totalCount > allTracks.length && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 20 }}>
              <button onClick={loadMore} disabled={loadingMore} style={btnGhost}>
                {loadingMore ? '…' : tr('loadMore')}
              </button>
            </div>
          )}

          {data.similarArtists && data.similarArtists.length > 0 && (
            <section style={{ ...surface, marginTop: 28 }}>
              <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>هنرمندان هم‌سبک و پیشنهادی</h2>
              <div style={{ display: 'flex', gap: 14, overflowX: 'auto', paddingBottom: 6 }}>
                {data.similarArtists.map((sim) => (
                  <Link
                    key={sim.id}
                    href={`/artist/${encodeURIComponent(sim.slug)}`}
                    style={{ minWidth: 110, textAlign: 'center', textDecoration: 'none', color: 'inherit' }}
                  >
                    <Image
                      src={sim.avatarUrl ?? '/icon.svg'}
                      alt=""
                      width={88}
                      height={88}
                      unoptimized
                      style={{ borderRadius: 999, objectFit: 'cover', background: 'var(--border)' }}
                    />
                    <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6 }}>
                      {sim.name}{sim.verified ? ' ✓' : ''}
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {status === 'loading' && <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>}
      {status !== 'ok' && status !== 'loading' && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 760, padding: '36px 20px 120px' };
const hero: React.CSSProperties = { display: 'flex', gap: 18, alignItems: 'center', margin: '18px 0 24px' };
const btn: React.CSSProperties = { ...btnSolid, padding: '8px 18px' };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '7px 14px' };
const row: React.CSSProperties = { display: 'flex', gap: 10, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const inlineBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, fontFamily: 'inherit' };
const msgStyle: React.CSSProperties = { ...surface, color: 'var(--accent)', padding: '8px 14px' };
