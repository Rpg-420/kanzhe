/** @jamiomusic/core — the single contract shared by every app (web/api/mobile/desktop). */

export * from './player-engine';
export * from './stream-url';
export * from './media-routing';
export * from './waveform';
export * from './lrc';
export * from './prefs';
export * from './variant-picker';
export * from './room-messages';
export * from './i18n';
export * from './api-client';
export * from './credential-origin';
export * from './jalali';
export * from './playlist-export';
export * from './cover-color';
export * from './loudness';
export * from './waveform-crossfade';
export * from './gapless';
export * from './dj-transition';

import { faNum, type Locale } from './i18n';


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
  genre?: string | null;
  releaseYear?: number | null;
  coverUrl: string;
  streamUrl: string;
  duration: number;
  qualityBitrate: number;
  source: TrackSource;
  /** Catalogue rows exist only after a live stream probe passed (2xx/206). */
  hasMeasuredStream: boolean;
  /** Measured loudness of the master, in dB (null until the analyser ran). */
  gainDb?: number | null;
  /** Measured true peak, 0…1 (null until the analyser ran). */
  peak?: number | null;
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

/** `mm:ss` for track lengths, in the locale's digits. */
export const formatDuration = (seconds: number, locale: Locale = 'fa'): string => {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const mm = String(Math.floor(s / 60));
  const ss = String(s % 60).padStart(2, '0');
  return locale === 'fa' ? `${faNum(mm)}:${faNum(ss)}` : `${mm}:${ss}`;
};
