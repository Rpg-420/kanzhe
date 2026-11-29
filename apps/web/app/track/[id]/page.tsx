'use client';

/**
 * Track detail / share target. Every row in the library used to be a dead end:
 * there was no canonical URL to send someone. This page resolves a track by id
 * and lets the shared player start it.
 */
import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { formatDuration, type Track } from '@jamiomusic/core';
import { useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';
import { downloadUrl } from '../../api';
import { TrackComments } from './comments';
import { btnSolid, btnGhost as btnGhostToken, pageWrap, surface } from '@jamiomusic/ui';

interface TrackDetail extends Track {
  artist?: { id: string; name: string; slug: string; avatarUrl: string | null } | null;
  createdAt?: string;
  genre?: string | null;
  releaseYear?: number | null;
}

export default function TrackPage() {
  const { id } = useParams<{ id: string }>();
  const { locale, t: tr, num } = useLocale();
  const player = usePlayer();
  const [copied, setCopied] = useState(false);
  /**
   * `navigator.share` must not be read during render: this component also
   * renders on the server (where `navigator` is absent), so branching on it
   * inline produced markup the client immediately disagreed with.
   */
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
  }, []);

  // 404/403/offline each get their own sentence and a retry button instead of
  // the old permanent "loading…".
  const { data, status, error, retry } = useResource<{ track: TrackDetail }>(id ? `/tracks/${encodeURIComponent(id)}` : null);
  const track = data?.track ?? null;

  // More tracks from the same artist
  const relatedRes = useResource<{ tracks: TrackDetail[] }>(
    track ? `/tracks?q=${encodeURIComponent(track.artistName)}&limit=7` : null
  );
  const relatedTracks = (relatedRes.data?.tracks ?? [])
    .filter((t) => t.id !== track?.id)
    .slice(0, 5);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked — the address bar still has the URL */
    }
  };

  if (!track) {
    return (
      <main id="main" style={wrap}>
        <Link href="/" style={link}>{tr('backToPlayer')}</Link>
        {status === 'loading'
          ? <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>
          : <ResourceMessage status={status} error={error} retry={retry} />}
      </main>
    );
  }

  return (
    <main id="main" style={wrap}>
      <Link href="/" style={link}>{tr('backToPlayer')}</Link>
      <section style={card}>
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'center' }}>
          {/* Arbitrary cover hosts; `unoptimized` keeps the original URL. */}
          <Image
            src={track.coverUrl ?? '/icon.svg'}
            alt=""
            width={180}
            height={180}
            unoptimized
            style={{ borderRadius: 14, objectFit: 'cover', background: 'var(--border)' }}
          />
          <div style={{ flex: 1, minWidth: 220 }}>
            <h1 style={{ margin: '0 0 6px', fontSize: 26 }}>{track.title}</h1>
            <p style={{ margin: '0 0 10px', color: 'var(--muted)' }}>
              {track.artist ? (
                <Link href={`/artist/${track.artist.id}`} style={link}>{track.artistName}</Link>
              ) : track.artistName}
              {track.albumTitle ? (
                <>
                  {' · '}
                  <Link href={`/album?title=${encodeURIComponent(track.albumTitle)}&artist=${encodeURIComponent(track.artistName)}`} style={link}>
                    {track.albumTitle}
                  </Link>
                </>
              ) : ''}
            </p>
            <p style={{ margin: '0 0 14px', color: 'var(--muted)', fontSize: 13, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span>{num(track.qualityBitrate)} kbps</span>
              {track.duration > 0 ? <> · <span dir="ltr">{formatDuration(track.duration, locale)}</span></> : ''}
              {track.releaseYear ? <> · <span>{num(track.releaseYear)}</span></> : ''}
              <span>· {track.source}</span>
              {track.genre && (
                <Link
                  href={`/archive?genre=${encodeURIComponent(track.genre)}`}
                  style={{ background: 'var(--border)', color: 'var(--fg)', textDecoration: 'none', padding: '2px 8px', borderRadius: 4, fontSize: 11, marginInlineStart: 6 }}
                >
                  {track.genre}
                </Link>
              )}
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button style={btn} onClick={() => player.playTrack(track)}>{tr('play')}</button>
              <button style={btnGhost} onClick={() => void copyLink()}>{copied ? tr('copiedLink') : tr('copyLink')}</button>
              {/* `download` is ignored on a cross-origin link; `?download=1`
                  makes the API send Content-Disposition: attachment. */}
              <a
                href={downloadUrl(track.id)}
                style={{ ...btnGhost, textDecoration: 'none' }}
              >{tr('download')}</a>
              {canShare && (
                <button
                  style={btnGhost}
                  onClick={() => void navigator.share({ title: track.title, text: `${track.title} — ${track.artistName}`, url: window.location.href }).catch(() => {})}
                >{tr('share')}</button>
              )}
              <button
                type="button"
                style={btnGhost}
                onClick={() => {
                  const origin = typeof window !== 'undefined' ? window.location.origin : '';
                  const code = `<iframe src="${origin}/embed/track/${track.id}" width="100%" height="120" frameborder="0" allow="autoplay"></iframe>`;
                  void navigator.clipboard?.writeText(code).catch(() => {});
                }}
                title="کپی کد iframe برای قرار دادن در سایت یا وبلاگ"
              >&lt;/&gt; کد امبد</button>
            </div>
          </div>
        </div>
      </section>

      {/* More tracks from this artist */}
      {relatedTracks.length > 0 && (
        <section style={{ ...card, marginTop: 16 }}>
          <h2 style={{ fontSize: 17, margin: '0 0 12px' }}>سایر آثار {track.artistName}</h2>
          <div style={{ display: 'grid', gap: 6 }}>
            {relatedTracks.map((rel) => (
              <div key={rel.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <Image src={rel.coverUrl || '/icon.svg'} alt="" width={40} height={40} unoptimized style={{ borderRadius: 6, objectFit: 'cover' }} />
                  <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <Link href={`/track/${rel.id}`} style={{ color: 'inherit', textDecoration: 'none', fontWeight: 600, fontSize: '0.95rem' }}>{rel.title}</Link>
                    <div style={{ color: 'var(--muted)', fontSize: 12 }}>{rel.albumTitle || rel.artistName}</div>
                  </div>
                </div>
                <button style={{ ...btnGhost, fontSize: '0.82rem', padding: '3px 10px' }} onClick={() => player.playTrack(rel)}>
                  {tr('play')}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* The comment timeline is its own read: a broken list must not take the
          player above it down with it. */}
      <TrackComments track={track} />
    </main>
  );
}

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 760, padding: '36px 20px 120px' };
const card: React.CSSProperties = { ...surface, borderRadius: 14, padding: 20, marginTop: 16 };
const link: React.CSSProperties = { color: 'var(--accent)' };
const btn: React.CSSProperties = btnSolid;
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '8px 14px' };
