'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { btnGhost as btnGhostToken, btnSolid, pageWrap, sectionTitle, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../../i18n';
import { toPlayerTrack, usePlayer } from '../../player';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { relativeTime } from '../../relative-time';
import { localeTag } from '@jamiomusic/core';

interface RadioTrack {
  id: string;
  title: string;
  artistName: string;
  coverUrl: string | null;
  streamUrl: string;
  duration: number;
  genre?: string | null;
  playedAt: string;
  isLive?: boolean;
}

interface UserRadioData {
  user: { id: string; displayName: string; showActivity: boolean };
  nowPlaying: RadioTrack | null;
  recentTracks: RadioTrack[];
}

export default function PersonalRadioPage({ params }: { params: Promise<{ id: string }> }) {
  const player = usePlayer();
  const { locale, t: tr } = useLocale();
  const [id, setId] = useState<string | null>(null);

  useEffect(() => {
    void params.then((p) => setId(p.id));
  }, [params]);

  const { data, status, error, retry } = useResource<UserRadioData>(
    id ? `/users/${encodeURIComponent(id)}/radio` : null,
  );

  function tuneIn() {
    if (!data?.recentTracks.length) return;
    player.setEndlessRadio(true);
    const queue = data.recentTracks.map((t) => toPlayerTrack({
      id: t.id,
      title: t.title,
      artistName: t.artistName,
      coverUrl: t.coverUrl,
      streamUrl: t.streamUrl,
      duration: t.duration,
    }));
    player.playQueue(queue, 0);
  }

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <Link href={id ? `/u/${encodeURIComponent(id)}` : '/'} style={btnGhost}>
          ← بازگشت به پروفایل
        </Link>
        <LocaleToggle />
      </div>

      {status === 'loading' && <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>}
      {status !== 'ok' && status !== 'loading' && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}

      {status === 'ok' && data && (
        <>
          <header style={hero}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <Image
                src={data.nowPlaying?.coverUrl || '/icon.svg'}
                alt=""
                width={96}
                height={96}
                unoptimized
                style={{ borderRadius: 12, objectFit: 'cover', background: 'var(--border)' }}
              />
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontSize: 12, color: data.nowPlaying?.isLive ? 'var(--accent)' : 'var(--muted)', fontWeight: 700 }}>
                  {data.nowPlaying?.isLive ? '● در حال پخش زنده' : '📻 ایستگاه رادیوی شخصی'}
                </div>
                <h1 style={{ margin: '4px 0', fontSize: 26 }}>رادیو {data.user.displayName}</h1>
                {data.nowPlaying ? (
                  <p style={{ margin: '4px 0 12px', color: 'var(--muted)' }}>
                    آخرین قطعه: <strong style={{ color: 'var(--fg)' }}>{data.nowPlaying.title}</strong> — {data.nowPlaying.artistName}
                    {' '}({relativeTime(data.nowPlaying.playedAt, localeTag(locale))})
                  </p>
                ) : (
                  <p style={{ margin: '4px 0 12px', color: 'var(--muted)' }}>
                    {data.user.showActivity
                      ? 'هنوز هیچ قطعه‌ای در این ایستگاه پخش نشده است.'
                      : 'این کاربر نمایش فعالیت‌های شنیداری خود را خصوصی کرده است.'}
                  </p>
                )}
                {data.recentTracks.length > 0 && (
                  <button type="button" style={btn} onClick={tuneIn}>
                    ▶ هم‌شنوایی و پخش ایستگاه ({data.recentTracks.length})
                  </button>
                )}
              </div>
            </div>
          </header>

          {data.recentTracks.length > 0 && (
            <section style={card}>
              <h2 style={h2}>قطعات اخیر ایستگاه</h2>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
                {data.recentTracks.map((track, idx) => (
                  <li key={track.id} style={row}>
                    <Image
                      src={track.coverUrl || '/icon.svg'}
                      alt=""
                      width={40}
                      height={40}
                      unoptimized
                      style={{ borderRadius: 6, objectFit: 'cover', background: 'var(--border)' }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {track.title}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {track.artistName} · {relativeTime(track.playedAt, localeTag(locale))}
                      </div>
                    </div>
                    <button
                      type="button"
                      style={btnGhost}
                      onClick={() => {
                        const queue = data.recentTracks.map((t) => toPlayerTrack({
                          id: t.id,
                          title: t.title,
                          artistName: t.artistName,
                          coverUrl: t.coverUrl,
                          streamUrl: t.streamUrl,
                          duration: t.duration,
                        }));
                        player.playQueue(queue, idx);
                      }}
                    >
                      ▶ پخش
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 820 };
const card: React.CSSProperties = { ...surface, padding: 16, marginBottom: 14 };
const hero: React.CSSProperties = { ...surface, padding: 20, marginBottom: 14 };
const h2 = sectionTitle;
const btn = btnSolid;
const btnGhost = btnGhostToken;
const row: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: '8px 10px',
  borderRadius: 10,
  border: '1px solid var(--border)',
};
