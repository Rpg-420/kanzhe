'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration, type Track } from '@jamiomusic/core';
import { API } from '../../../api';
import { ResourceMessage } from '../../../resource-state';
import { useResource } from '../../../use-resource';
import { useLocale } from '../../../i18n';
import { IconPause, IconPlay } from '../../../components/Icons';

export default function EmbedTrackPage({ params }: { params: Promise<{ id: string }> }) {
  const { locale, t: tr } = useLocale();
  const [id, setId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [pos, setPos] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    void params.then((p) => setId(p.id));
  }, [params]);

  const { data, status, error, retry } = useResource<{ track: Track }>(id ? `/tracks/${encodeURIComponent(id)}` : null);
  const track = data?.track;

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
      return;
    }
    setAudioError(false);
    setLoadingAudio(true);
    void audio
      .play()
      .then(() => {
        setPlaying(true);
        setLoadingAudio(false);
      })
      .catch(() => {
        setPlaying(false);
        setLoadingAudio(false);
        setAudioError(true);
      });
  }

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 12,
        background: 'var(--bg)',
        color: 'var(--fg)',
      }}
    >
      {status !== 'ok' && status !== 'idle' && status !== 'loading' ? (
        <ResourceMessage status={status} error={error} retry={retry} />
      ) : !track ? (
        <div
          className="jm-skeleton"
          role="status"
          aria-live="polite"
          aria-label={tr('loading')}
          style={{ width: '100%', maxWidth: 520, height: 104, borderRadius: 14 }}
        />
      ) : (
        <div
          style={{
            width: '100%',
            maxWidth: 520,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            borderRadius: 14,
            padding: 14,
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            boxShadow: '0 8px 24px rgba(0,0,0,.35)',
          }}
        >
          <Image
            src={track.coverUrl || '/icon.svg'}
            alt=""
            width={72}
            height={72}
            unoptimized
            style={{ borderRadius: 10, objectFit: 'cover', background: 'var(--border)' }}
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {track.title}
            </div>
            <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>{track.artistName}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={togglePlay}
                disabled={loadingAudio}
                aria-busy={loadingAudio}
                style={playBtn}
              >
                {loadingAudio ? (
                  <span>{tr('loading')}</span>
                ) : playing ? (
                  <><IconPause size={16} /> {tr('pause')}</>
                ) : (
                  <><IconPlay size={16} /> {tr('play')}</>
                )}
              </button>
              <span style={{ fontSize: 12, color: 'var(--muted)', direction: 'ltr' }} dir="ltr">
                {formatDuration(pos, locale)} / {formatDuration(track.duration || 0, locale)}
              </span>
              <Link
                href={`/track/${encodeURIComponent(track.id)}`}
                target="_blank"
                style={{ marginInlineStart: 'auto', fontSize: 12, color: 'var(--accent)', textDecoration: 'none' }}
              >
                Kanzhe Radio
              </Link>
            </div>
            {audioError && (
              <p role="alert" style={{ margin: '8px 0 0', color: 'var(--danger-fg)', fontSize: 12 }}>
                {tr('streamPlayFailed')}
              </p>
            )}
          </div>
          <audio
            ref={audioRef}
            preload="metadata"
            src={`${API}/api/v1/stream/${encodeURIComponent(track.id)}`}
            onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
            onPlay={() => { setPlaying(true); setAudioError(false); }}
            onPlaying={() => { setPlaying(true); setLoadingAudio(false); setAudioError(false); }}
            onWaiting={() => setLoadingAudio(true)}
            onCanPlay={() => setLoadingAudio(false)}
            onPause={() => { setPlaying(false); setLoadingAudio(false); }}
            onEnded={() => { setPlaying(false); setLoadingAudio(false); }}
            onError={() => { setPlaying(false); setLoadingAudio(false); setAudioError(true); }}
          />
        </div>
      )}
    </main>
  );
}

const playBtn: React.CSSProperties = {
  background: 'var(--accent)',
  color: 'var(--on-accent)',
  border: 'none',
  borderRadius: 999,
  padding: '10px 18px',
  minHeight: 44,
  minWidth: 44,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 13,
};
