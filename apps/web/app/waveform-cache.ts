'use client';

/**
 * Seek-strip waveforms: one fetch per track per session.
 *
 * The API computes the peaks once and stores them on the track, so the client
 * caches the answer by track id in a module-level map — switching back to a
 * track that already drew must not cost another request. A track with no
 * measurable source answers 404 (503 when the server has no ffmpeg); both are
 * remembered as "no waveform" and the seek bar stays the plain slider.
 *
 * `useWaveform` reads that cache synchronously during render, which is what
 * makes a new track start from a flat placeholder instead of the previous
 * track's shape.
 */
import { useEffect, useState } from 'react';
import { sanitizeWaveform } from '@jamiomusic/core';
import { api } from './api';

/** `id → bins`, or `null` once the API has told us there are none. */
const cache = new Map<string, number[] | null>();
const inflight = new Map<string, Promise<number[] | null>>();

export type WaveformStatus = 'idle' | 'loading' | 'ready' | 'missing';

export interface WaveformState {
  /** The 0…100 peaks, when available. */
  bins: number[] | null;
  status: WaveformStatus;
}

/** The cached value for a track: `undefined` = never asked. */
export function cachedWaveform(trackId: string): number[] | null | undefined {
  return cache.get(trackId);
}

/** Fetch (or reuse) one track's waveform. Never rejects, never refetches. */
export function loadWaveform(trackId: string): Promise<number[] | null> {
  const known = cache.get(trackId);
  if (known !== undefined) return Promise.resolve(known);
  const running = inflight.get(trackId);
  if (running) return running;

  const request = api
    .get<{ bins?: unknown }>(`/tracks/${encodeURIComponent(trackId)}/waveform`)
    .then((res) => {
      // 404/503/offline: a missing waveform is not an error to shout about.
      const bins = res.ok ? sanitizeWaveform(res.data?.bins) : null;
      cache.set(trackId, bins);
      return bins;
    })
    .catch(() => {
      cache.set(trackId, null);
      return null;
    })
    .finally(() => {
      inflight.delete(trackId);
    });
  inflight.set(trackId, request);
  return request;
}

/** The current track's waveform, with a status for the placeholder states. */
export function useWaveform(trackId: string | null): WaveformState {
  /** Only a completion signal — the values themselves live in the module cache. */
  const [, bump] = useState(0);
  const known = trackId ? cache.get(trackId) : undefined;

  useEffect(() => {
    if (!trackId || cache.has(trackId)) return;
    let alive = true;
    void loadWaveform(trackId).then(() => {
      if (alive) bump((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [trackId]);

  if (!trackId) return { bins: null, status: 'idle' };
  if (known === undefined) return { bins: null, status: 'loading' };
  if (known === null) return { bins: null, status: 'missing' };
  return { bins: known, status: 'ready' };
}
