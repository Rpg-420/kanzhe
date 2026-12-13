'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration, type Track } from '@jamiomusic/core';
import { API } from '../../../api';
import { ResourceMessage } from '../../../resource-state';
import { useResource } from '../../../use-resource';

export default function EmbedTrackPage({ params }: { params: Promise<{ id: string }> }) {
  const [id, setId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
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
    } else {
      void audio.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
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
        <div style={{ color: 'var(--muted)', fontSize: 13 }}>در حال بارگذاری قطعه...</div>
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
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
              <button
                type="button"
                onClick={togglePlay}
                style={playBtn}
              >
                {playing ? '⏸ توقف' : '▶ پخش'}
              </button>
              <span style={{ fontSize: 12, color: 'var(--muted)', direction: 'ltr' }}>
                {formatDuration(pos, 'fa')} / {formatDuration(track.duration || 0, 'fa')}
              </span>
              <Link
                href={`/track/${encodeURIComponent(track.id)}`}
                target="_blank"
                style={{ marginInlineStart: 'auto', fontSize: 12, color: 'var(--accent)', textDecoration: 'none' }}
              >
                Kanzhe Radio ↗
              </Link>
            </div>
          </div>
          <audio
            ref={audioRef}
            src={`${API}/api/v1/stream/${encodeURIComponent(track.id)}`}
            onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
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
  padding: '6px 14px',
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 13,
};
