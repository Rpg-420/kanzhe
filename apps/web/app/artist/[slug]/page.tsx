'use client';

import studio from '../../catalog-studio.module.css';
/**
 * Artist page — avatar, all tracks, follow button, inline play, sorting & pagination.
 *
 * The route param may be a slug or an id, so the load tries both; a 404 on both
 * is a real "not found" screen now instead of an endless "loading…".
 */
import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration, type Track } from '@kanzhe/core';
import { btnSolid, btnGhost as btnGhostToken, surface } from '@kanzhe/ui';
import { LocaleToggle, useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';
import { api } from '../../api';
import { storageGet } from '../../storage';
import { EqualizerBars, IconCheck, IconList, IconPlay, IconStar } from '../../components/Icons';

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
  const [followBusy, setFollowBusy] = useState(false);
  const slugRef = useRef(slug);
  slugRef.current = slug;
  const sortRef = useRef(sort);
  sortRef.current = sort;
  const followSeq = useRef(0);
  const followBusyRef = useRef(false);
  const loadingMoreRef = useRef(false);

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
    const seq = followSeq.current;
    void api.get<{ artists?: { id: string }[] }>('/follows').then((res) => {
      if (cancelled || !res.ok || !res.data) return;
      // A click made while this read was in flight wins over the stale list.
      if (followSeq.current !== seq) return;
      setFollowing((res.data.artists ?? []).some((a) => a.id === artistId));
    });
    return () => { cancelled = true; };
  }, [token, artistId]);

  const toggleFollow = async () => {
    if (!data || followBusyRef.current) return;
    if (!token) { setMsg(tr('followNeedsLogin')); return; }
    const wasFollowing = following;
    followSeq.current += 1;
    followBusyRef.current = true;
    setFollowBusy(true);
    const res = wasFollowing
      ? await api.del(`/artists/${data.artist.id}/follow`)
      : await api.post(`/artists/${data.artist.id}/follow`);
    followBusyRef.current = false;
    setFollowBusy(false);
    if (res.ok) {
      setFollowing(!wasFollowing);
      setMsg(wasFollowing ? tr('artistUnfollowed') : tr('artistFollowedToast'));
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
    if (!slug || loadingMoreRef.current) return;
    const reqSlug = slug;
    const reqSort = sort;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setMsg('');
    const offset = allTracks.length;
    const endpoint = data?.artist?.id
      ? `/artists/by-id/${encodeURIComponent(data.artist.id)}?sort=${reqSort}&offset=${offset}&limit=60`
      : `/artists/by-slug/${encodeURIComponent(reqSlug)}?sort=${reqSort}&offset=${offset}&limit=60`;
    const res = await api.get<ArtistData>(endpoint);
    loadingMoreRef.current = false;
    setLoadingMore(false);
    // The artist or sort order changed while this page was in flight; drop it.
    if (slugRef.current !== reqSlug || sortRef.current !== reqSort) return;
    if (!res.ok || !res.data) {
      setMsg(res.error ?? tr('msgGenericError'));
      return;
    }
    const incoming = res.data.tracks ?? [];
    if (incoming.length > 0) {
      setExtraTracks((prev) => {
        const seen = new Set(prev.map((track) => track.id));
        return [...prev, ...incoming.filter((track) => !seen.has(track.id))];
      });
    }
  };

  return (
    <div id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Link href={`/artist/${slug}/aliases`} className="jm-ctl">نام‌های دیگر</Link>
          <Link href={`/artist/${slug}/credits`} className="jm-ctl">اعتبارها</Link>
          <LocaleToggle />
        </span>
      </div>
      {data && (
        <header className={`jm-hero jm-liquid-glass ${studio.artist}`}>
          {(data.artist.bannerUrl || data.artist.avatarUrl) && (
            <div
              className="jm-hero-blur-bg"
              style={{ backgroundImage: `url("${data.artist.bannerUrl ?? data.artist.avatarUrl}")` }}
            />
          )}
          {/* Arbitrary avatar hosts; `unoptimized` keeps the original URL. */}
          <Image src={data.artist.avatarUrl ?? '/icon.svg'} alt="" width={196} height={196} unoptimized />
          <div>
            <h1>
              <bdi>{data.artist.name}</bdi>
              {data.artist.verified && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, background: 'var(--accent)', color: 'var(--on-accent)', padding: '2px 8px', borderRadius: 999 }}>
                  <IconCheck size={12} /> {tr('artistVerified')}
                </span>
              )}
            </h1>
            {data.artist.bio && (
              <p style={{ color: 'var(--fg)', opacity: 0.85, fontSize: 14, margin: '8px 0 4px', maxWidth: 560, lineHeight: 1.6 }}>
                {data.artist.bio}
              </p>
            )}
            <p className={studio.facts}>
              {tr('artistTrackCount', { n: num(totalCount) })}
              {artistAlbums.length > 0 && <a href="#discography">{tr('albumsCount', { n: num(artistAlbums.length) })}</a>}
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
              <button
                onClick={playAll}
                disabled={allTracks.length === 0}
                style={{ ...btn, borderRadius: 999 }}
              >
                <IconPlay size={16} /> {tr('playAll')}
              </button>
              <button
                onClick={() => void toggleFollow()}
                disabled={followBusy}
                aria-pressed={following}
                style={following ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)', borderRadius: 999 } : { ...btnGhost, borderRadius: 999 }}
              >
                <IconStar size={15} fill={following ? 'currentColor' : 'none'} /> {following ? tr('followed') : tr('followCta')}
              </button>
            </div>
          </div>
        </header>
      )}
      {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}

      {data && (
        <>
          <div className={studio.discography}>
            <section>
              <div className="jm-tbar">
                <span className="jm-tbar-label">{tr('archiveSortLabel')}</span>
                <button
                  type="button"
                  onClick={() => setSort('recent')}
                  aria-pressed={sort === 'recent'}
                  className="jm-chip"
                >
                  {tr('sortRecent')}
                </button>
                <button
                  type="button"
                  onClick={() => setSort('title')}
                  aria-pressed={sort === 'title'}
                  className="jm-chip"
                >
                  {tr('sortTitle')}
                </button>
                <span className="jm-tbar-spacer" />
                <span className="jm-tbar-label">{tr('artistTrackCount', { n: num(allTracks.length) })}</span>
              </div>

              <ul className="jm-list">
                {allTracks.map((track) => {
                  const active = currentId === track.id;
                  return (
                    <li key={track.id} className="jm-row" data-active={active ? 'true' : undefined}>
                      <Image
                        src={track.coverUrl ?? '/icon.svg'}
                        alt=""
                        width={44}
                        height={44}
                        unoptimized
                        loading="lazy"
                        className="jm-row-art"
                      />
                      <button
                        type="button"
                        onClick={() => play(track)}
                        aria-label={active ? tr('nowPlaying') : `${tr('play')}: ${track.title}`}
                        style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', padding: 0 }}
                      >
                        <span className="jm-row-title">
                          <span>{track.title}</span>
                          {active && <EqualizerBars active={player.state.playing} />}
                        </span>
                        <span className="jm-row-sub">
                          {track.albumTitle ? `${track.albumTitle} · ` : ''}
                          {num(track.qualityBitrate)} kbps
                          {track.duration ? <> · <span dir="ltr">{formatDuration(track.duration, locale)}</span></> : ''}
                        </span>
                      </button>
                      <span className="jm-row-actions">
                        <button
                          type="button"
                          className="jm-ctl jm-ctl-icon jm-desktop-only"
                          aria-label={`${tr('queueAddAction')}: ${track.title}`}
                          onClick={() => player.enqueue(track)}
                        >
                          <IconList size={16} />
                        </button>
                        <Link href={`/track/${encodeURIComponent(track.id)}`} className="jm-ctl">{tr('archiveDetails')}</Link>
                      </span>
                    </li>
                  );
                })}
                {allTracks.length === 0 && <li className="jm-row" style={{ color: 'var(--muted)' }}>{tr('artistNoTracks')}</li>}
              </ul>

              {totalCount > allTracks.length && (
                <div style={{ display: 'flex', justifyContent: 'center', marginTop: 20 }}>
                  <button onClick={loadMore} disabled={loadingMore} style={btnGhost}>
                    {loadingMore ? '…' : tr('loadMore')}
                  </button>
                </div>
              )}
            </section>
            {artistAlbums.length > 0 && (
              <section id="discography" className={studio.discs}>
                <div className="jm-section-head">
                  <h2>{tr('topNavAlbums')}</h2>
                  <span className="jm-section-count">{tr('albumsCount', { n: num(artistAlbums.length) })}</span>
                </div>
                <div className="jm-rail-scroll">
                  {artistAlbums.map((alb) => (
                    <Link
                      key={alb.title}
                      href={`/album?title=${encodeURIComponent(alb.title)}&artist=${encodeURIComponent(data.artist.name)}`}
                      className="jm-magic-card"
                      style={{ minWidth: 146, maxWidth: 146, textDecoration: 'none', color: 'inherit' }}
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
                        {tr('albumsTrackCount', { n: num(alb.count) })}{alb.releaseYear ? ` · ${num(alb.releaseYear)}` : ''}
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}
        </div>
          {data.similarArtists && data.similarArtists.length > 0 && (
            <section style={{ ...surface, marginTop: 28 }}>
              <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>{tr('artistSimilar')}</h2>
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, fontWeight: 600, marginTop: 6 }}>
                      {sim.name}{sim.verified ? <IconCheck size={12} /> : null}
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {status === 'loading' && (
        <div style={{ display: 'grid', gap: 10, marginTop: 14 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 120, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      )}
      {status !== 'ok' && status !== 'loading' && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}
    </div>
  );
}


const btn: React.CSSProperties = { ...btnSolid, padding: '8px 18px' };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '7px 14px' };
const msgStyle: React.CSSProperties = { ...surface, color: 'var(--accent-text)', padding: '8px 14px' };
