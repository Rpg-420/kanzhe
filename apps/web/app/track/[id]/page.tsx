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
import { formatDuration, type Track } from '@kanzhe/core';
import { useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';
import { downloadUrl } from '../../api';
import { TrackComments } from './comments';
import { ReportButton } from '../../components/ReportButton';
import { btnSolid, btnGhost as btnGhostToken, surface } from '@kanzhe/ui';
import { EqualizerBars, IconDownload, IconList, IconPlay } from '../../components/Icons';

interface TrackDetail extends Track {
  artist?: { id: string; name: string; slug: string; avatarUrl: string | null } | null;
  createdAt?: string;
  genre?: string | null;
  releaseYear?: number | null;
}

/** Raw crawl/source identifiers shown as readable names, never as enum codes. */
const SOURCE_LABELS: Record<string, { fa: string; en: string }> = {
  deezer: { fa: 'دیزر', en: 'Deezer' },
  itunes: { fa: 'آیتونز', en: 'iTunes' },
  jiosaavn: { fa: 'جیوساون', en: 'JioSaavn' },
  audius: { fa: 'آدیوس', en: 'Audius' },
  youtube: { fa: 'یوتیوب', en: 'YouTube' },
  soundcloud: { fa: 'ساندکلود', en: 'SoundCloud' },
  spotify: { fa: 'اسپاتیفای', en: 'Spotify' },
  local: { fa: 'محلی', en: 'Local' },
  upload: { fa: 'بارگذاری', en: 'Upload' },
  telegram: { fa: 'تلگرام', en: 'Telegram' },
  radiojavan: { fa: 'رادیو جوان', en: 'Radio Javan' },
};
function sourceLabel(source: string | null | undefined, locale: 'fa' | 'en'): string {
  if (!source) return '';
  const entry = SOURCE_LABELS[source.trim().toLowerCase()];
  return entry ? entry[locale] : source;
}

export default function TrackPage() {
  const { id } = useParams<{ id: string }>();
  const { locale, t: tr, num } = useLocale();
  const player = usePlayer();
  const [copied, setCopied] = useState(false);
  const [embedCopied, setEmbedCopied] = useState(false);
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
  // The route serves both forms: a UUID resolves by id, a slug by slug. Sitemap and
  // shared links use slugs, which are stable and readable.
  const isUuid = Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
  const { data, status, error, retry } = useResource<{ track: TrackDetail }>(
    id ? (isUuid ? `/tracks/${encodeURIComponent(id)}` : `/tracks/by-slug/${encodeURIComponent(id)}`) : null,
  );
  const track = data?.track ?? null;

  // More tracks from the same artist. The search endpoint can return loose /
  // phonetic matches or titles containing the artist name, so only keep rows
  // that actually belong to this artist (by id when both carry one).
  const relatedRes = useResource<{ tracks: TrackDetail[] }>(
    track ? `/tracks?q=${encodeURIComponent(track.artistName)}&limit=12` : null
  );
  const artistKey = track?.artistName.trim().toLocaleLowerCase();
  const artistId = track?.artist?.id ?? null;
  const relatedTracks = (relatedRes.data?.tracks ?? [])
    .filter((t) => {
      if (!track || t.id === track.id) return false;
      if (artistId && t.artist?.id) return t.artist.id === artistId;
      return t.artistName.trim().toLocaleLowerCase() === artistKey;
    })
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
      <main id="main" className="jm-page">
        <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
        {status === 'loading'
          ? (
            <div style={{ display: 'grid', gap: 10, marginTop: 14 }} role="status" aria-live="polite" aria-label={tr('loading')}>
              <div className="jm-skeleton" style={{ height: 120, borderRadius: 14 }} />
              <div className="jm-skeleton" style={{ height: 52 }} />
            </div>
          )
          : <ResourceMessage status={status} error={error} retry={retry} />}
      </main>
    );
  }

  return (
    <main id="main" className="jm-page">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          // A track title is user/crawler supplied: JSON.stringify alone does not
          // escape `</script>`, so a title could close this block and inject
          // markup. `<` becomes \u003c, which JSON parses back to the same string.
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'MusicRecording',
            name: track.title,
            byArtist: {
              '@type': 'MusicGroup',
              name: track.artistName,
            },
            ...(track.albumTitle ? { inAlbum: { '@type': 'MusicAlbum', name: track.albumTitle } } : {}),
            ...(track.coverUrl ? { image: track.coverUrl } : {}),
            ...(track.duration ? { duration: `PT${Math.max(1, Math.round(track.duration))}S` } : {}),
          }).replace(/</g, '\\u003c'),
        }}
      />
      <div className="jm-page-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
          <Link href={`/track/${track.id}/versions`} className="jm-ctl">نسخه‌ها</Link>
          <Link href={`/track/${track.id}/provenance`} className="jm-ctl">شفافیت منبع</Link>
          <Link href={`/track/${track.id}/credits`} className="jm-ctl">اعتبارها</Link>
          <Link href={`/clip/${track.id}`} className="jm-ctl">کلیپ ۱۵ثانیه‌ای</Link>
        </span>
        <button
          type="button"
          className="jm-ctl"
          onClick={() => player.enqueue(track)}
          aria-label={`${tr('queueAddAction')}: ${track.title}`}
        >
          <IconList size={15} /> {tr('queueAddAction')}
        </button>
      </div>
      <section className="jm-hero jm-liquid-glass" style={{ ...card, marginTop: 14 }}>
        {track.coverUrl && (
          <div className="jm-hero-blur-bg" style={{ backgroundImage: `url("${track.coverUrl}")` }} />
        )}
        <div style={{ position: 'relative', zIndex: 1, display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'center', width: '100%' }}>
          {/* Arbitrary cover hosts; `unoptimized` keeps the original URL. */}
          <Image
            src={track.coverUrl ?? '/icon.svg'}
            alt=""
            width={180}
            height={180}
            unoptimized
            style={{ borderRadius: 16, objectFit: 'cover', background: 'var(--border)', boxShadow: '0 16px 40px rgba(0,0,0,0.45)' }}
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
              <span>· {sourceLabel(track.source, locale)}</span>
              {track.genre && (
                <Link href={`/archive?genre=${encodeURIComponent(track.genre)}`} className="jm-chip">
                  {track.genre}
                </Link>
              )}
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button style={{ ...btn, borderRadius: 999 }} onClick={() => player.playTrack(track)}>
                <IconPlay size={16} /> {tr('play')}
              </button>
              <button style={btnGhost} onClick={() => void copyLink()}>{copied ? tr('copiedLink') : tr('copyLink')}</button>
              {/* `download` is ignored on a cross-origin link; `?download=1`
                  makes the API send Content-Disposition: attachment. */}
              <a
                href={downloadUrl(track.id)}
                style={{ ...btnGhost, textDecoration: 'none' }}
              ><IconDownload size={15} /> {tr('download')}</a>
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
                  void navigator.clipboard
                    ?.writeText(code)
                    .then(() => {
                      setEmbedCopied(true);
                      window.setTimeout(() => setEmbedCopied(false), 2000);
                    })
                    .catch(() => undefined);
                }}
                title={locale === 'fa' ? 'کپی کد iframe برای قرار دادن در سایت یا وبلاگ' : 'Copy an iframe code for a site or blog'}
              >{embedCopied ? tr('copiedLink') : (locale === 'fa' ? '</> کد جای‌گذاری' : '</> Embed code')}</button>
            </div>
          </div>
        </div>
      </section>

      {/* More tracks from this artist */}
      {relatedTracks.length > 0 && (
        <section style={{ ...card, marginTop: 16 }}>
          <div className="jm-section-head">
            <h2>{tr('trackOtherArtist', { artist: track.artistName })}</h2>
            <span className="jm-section-count">{tr('archiveTrackCount', { n: num(relatedTracks.length) })}</span>
          </div>
          <ul className="jm-list">
            {relatedTracks.map((rel) => {
              const active = player.current?.id === rel.id;
              return (
                <li key={rel.id} className="jm-row" data-active={active ? 'true' : undefined}>
                  <Image src={rel.coverUrl || '/icon.svg'} alt="" width={44} height={44} unoptimized className="jm-row-art" />
                  <div className="jm-row-main">
                    <span className="jm-row-title">
                      <span>{rel.title}</span>
                      {active && <EqualizerBars active={player.state.playing} />}
                    </span>
                    <span className="jm-row-sub">{rel.albumTitle || rel.artistName}</span>
                  </div>
                  {rel.duration ? (
                    <span className="jm-row-dur" dir="ltr">{formatDuration(rel.duration, locale)}</span>
                  ) : null}
                  <span className="jm-row-actions">
                    <button
                      type="button"
                      className="jm-ctl jm-ctl-icon"
                      aria-label={active ? tr('nowPlaying') : `${tr('play')}: ${rel.title}`}
                      onClick={() => player.playTrack(rel)}
                    >
                      <IconPlay size={16} />
                    </button>
                    <Link href={`/track/${rel.id}`} className="jm-ctl">{tr('archiveDetails')}</Link>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* The comment timeline is its own read: a broken list must not take the
          player above it down with it. */}
      <TrackComments track={track} />

      <div style={{ marginTop: 10 }}>
        <ReportButton targetType="track" targetId={track.id} />
      </div>
    </main>
  );
}

const card: React.CSSProperties = { ...surface, borderRadius: 14, padding: 20, marginTop: 16 };
const link: React.CSSProperties = { color: 'var(--accent-text)' };
const btn: React.CSSProperties = btnSolid;
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '8px 14px' };
