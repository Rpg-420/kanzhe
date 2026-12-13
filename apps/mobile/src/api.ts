/**
 * One place for the mobile app's auth header and API payload normalisers.
 */
import type { Playlist } from './types';

export function authHeader(token?: string | null): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {};
}

export interface ApiPlaylistLike {
  id: string;
  title?: string | null;
  name?: string | null;
  coverUrl?: string | null;
  trackIds?: string[];
  items?: Array<{ track?: { id?: string; coverUrl?: string | null } | null }>;
}

/** Map API Playlist rows (`title` + `items`) to mobile's `Playlist` shape. */
export function mapApiPlaylist(raw: ApiPlaylistLike): Playlist {
  const itemTracks = Array.isArray(raw.items) ? raw.items : [];
  const trackIds = Array.isArray(raw.trackIds)
    ? raw.trackIds
    : itemTracks.map((it) => it.track?.id).filter((id): id is string => Boolean(id));
  const firstCover = itemTracks.find((it) => it.track?.coverUrl)?.track?.coverUrl ?? undefined;
  return {
    id: raw.id,
    name: (raw.title ?? raw.name ?? '').trim() || 'Playlist',
    trackIds,
    coverUrl: raw.coverUrl ?? firstCover,
  };
}

/** Preserve real audio file extension for iOS AVPlayer / Android local downloads. */
export function inferAudioExt(url: string | null | undefined): string {
  if (!url) return '.mp3';
  const clean = url.split(/[?#]/)[0] ?? '';
  const m = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i.exec(clean);
  return m ? `.${m[1]!.toLowerCase()}` : '.mp3';
}
