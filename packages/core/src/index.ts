/** @jamiomusic/core — the single contract shared by every app (web/api/mobile/desktop). */

export * from './player-engine';
export * from './i18n';


export type TrackSource =
  | 'LOCAL'
  | 'RADIO_JAVAN'
  | 'PERSIAN_HUB'
  | 'DEEZER'
  | 'PIPED_YOUTUBE'
  | 'LOCAL_FILE';

export interface Track {
  id: string;
  artistId?: string;
  slug: string;
  title: string;
  artistName: string;
  albumTitle?: string;
  coverUrl: string;
  streamUrl: string;
  duration: number;
  qualityBitrate: number;
  source: TrackSource;
  /** Catalogue rows exist only after a live stream probe passed (2xx/206). */
  hasMeasuredStream: boolean;
}

export interface Artist {
  id: string;
  name: string;
  slug: string;
  avatarUrl: string;
}

export interface ApiHealth {
  ok: boolean;
  version: string;
  uptimeSeconds: number;
}

/** Persian (۰۱۲۳۴۵۶۷۸۹) digits — the ONE formatter every surface uses (docs/UI-UX.md §1). */
export const faNum = (value: number | string): string =>
  String(value).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

/** `mm:ss` with Persian digits, for track lengths. */
export const formatDuration = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  return `${faNum(Math.floor(s / 60))}:${faNum(String(s % 60).padStart(2, '0'))}`;
};

/** Minimal typed API client — grows with the API, one place for every app. */
export function createApiClient(baseUrl: string) {
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`);
    if (!res.ok) throw new Error(`API ${res.status} on ${path}`);
    return (await res.json()) as T;
  };
  return {
    health: () => get<ApiHealth>('/api/v1/health'),
    tracks: () => get<{ tracks: Track[] }>('/api/v1/tracks'),
  };
}
