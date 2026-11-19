'use client';

/**
 * Track detail / share target. Every row in the library used to be a dead end:
 * there was no canonical URL to send someone. This page resolves a track by id
 * and lets the shared player start it.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { formatDuration, type Track } from '@jamiomusic/core';
import { useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';
import { downloadUrl } from '../../api';
import { TrackComments } from './comments';

interface TrackDetail extends Track {
  artist?: { id: string; name: string; slug: string; avatarUrl: string | null } | null;
  createdAt?: string;
}

export default function TrackPage() {
  const { id } = useParams<{ id: string }>();
  const { locale, t: tr, num } = useLocale();
  const player = usePlayer();
  const [copied, setCopied] = useState(false);

  // 404/403/offline each get their own sentence and a retry button instead of
  // the old permanent "loading…".
  const { data, status, error, retry } = useResource<{ track: TrackDetail }>(id ? `/tracks/${encodeURIComponent(id)}` : null);
  const track = data?.track ?? null;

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
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={track.coverUrl ?? '/icon.svg'}
            alt=""
            width={180}
            height={180}
            style={{ borderRadius: 14, objectFit: 'cover', background: 'var(--border)' }}
          />
          <div style={{ flex: 1, minWidth: 220 }}>
            <h1 style={{ margin: '0 0 6px', fontSize: 26 }}>{track.title}</h1>
            <p style={{ margin: '0 0 10px', color: 'var(--muted)' }}>
              {track.artist ? (
                <Link href={`/artist/${track.artist.id}`} style={link}>{track.artistName}</Link>
              ) : track.artistName}
              {track.albumTitle ? ` · ${track.albumTitle}` : ''}
            </p>
            <p style={{ margin: '0 0 14px', color: 'var(--muted)', fontSize: 13 }}>
              {num(track.qualityBitrate)} kbps
              {track.duration > 0 ? <> · <span dir="ltr">{formatDuration(track.duration, locale)}</span></> : ''}
              {` · ${track.source}`}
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
              {typeof navigator !== 'undefined' && navigator.share && (
                <button
                  style={btnGhost}
                  onClick={() => void navigator.share({ title: track.title, text: `${track.title} — ${track.artistName}`, url: window.location.href }).catch(() => {})}
                >{tr('share')}</button>
              )}
            </div>
          </div>
        </div>
      </section>
      {/* The comment timeline is its own read: a broken list must not take the
          player above it down with it. */}
      <TrackComments track={track} />
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 760, marginInline: 'auto', padding: '36px 20px 120px' };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 14, padding: 20, marginTop: 16 };
const link: React.CSSProperties = { color: 'var(--accent)' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '9px 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px', cursor: 'pointer', fontFamily: 'inherit' };
