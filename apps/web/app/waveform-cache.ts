'use client';

/**
 * Seek-strip waveforms: cache good answers and real 404s for the session.
 * Transient failures use a short negative-cache TTL instead of making a
 * temporary outage look like a track that can never have a waveform.
 */
import { useEffect, useState } from 'react';
import { sanitizeWaveform } from '@jamiomusic/core';
import { api } from './api';

/** `id → bins`, or `null` while the API says there are none/unavailable. */
const cache = new Map<string, number[] | null>();
const inflight = new Map<string, Promise<number[] | null>>();
/** Expiry timestamps for non-404 failures; absent for success and real misses. */
const retryAt = new Map<string, number>();
const TRANSIENT_RETRY_MS = 10_000;

export type WaveformStatus = 'idle' | 'loading' | 'ready' | 'missing';

export interface WaveformState {
  /** The 0…100 peaks, when available. */
  bins: number[] | null;
  status: WaveformStatus;
}

function expireTransient(trackId: string): void {
  const deadline = retryAt.get(trackId);
  if (deadline === undefined || deadline > Date.now()) return;
  cache.delete(trackId);
  retryAt.delete(trackId);
}

function miss(trackId: string, permanent: boolean): null {
  cache.set(trackId, null);
  if (permanent) retryAt.delete(trackId);
  else retryAt.set(trackId, Date.now() + TRANSIENT_RETRY_MS);
  return null;
}

/** The cached value for a track: `undefined` = never asked or retry is due. */
export function cachedWaveform(trackId: string): number[] | null | undefined {
  expireTransient(trackId);
  return cache.get(trackId);
}

/** Fetch (or reuse) one track's waveform. Never rejects. */
export function loadWaveform(trackId: string): Promise<number[] | null> {
  const known = cachedWaveform(trackId);
  if (known !== undefined) return Promise.resolve(known);
  const running = inflight.get(trackId);
  if (running) return running;

  const request = api
    .get<{ bins?: unknown }>(`/tracks/${encodeURIComponent(trackId)}/waveform`)
    .then((res) => {
      if (!res.ok) return miss(trackId, res.status === 404);
      const bins = sanitizeWaveform(res.data?.bins);
      cache.set(trackId, bins);
      retryAt.delete(trackId);
      return bins;
    })
    .catch(() => miss(trackId, false))
    .finally(() => {
      inflight.delete(trackId);
    });
  inflight.set(trackId, request);
  return request;
}

/** The current track's waveform, with a status for the placeholder states. */
export function useWaveform(trackId: string | null): WaveformState {
  /** A revision also wakes the effect when a negative-cache deadline expires. */
  const [revision, bump] = useState(0);
  const known = trackId ? cachedWaveform(trackId) : undefined;

  useEffect(() => {
    if (!trackId) return;
    let alive = true;
    const deadline = retryAt.get(trackId);
    if (cachedWaveform(trackId) !== undefined) {
      if (deadline === undefined) return () => { alive = false; };
      const timer = window.setTimeout(() => {
        if (alive) bump((n) => n + 1);
      }, Math.max(0, deadline - Date.now()));
      return () => {
        alive = false;
        window.clearTimeout(timer);
      };
    }

    void loadWaveform(trackId).then(() => {
      if (alive) bump((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [trackId, revision]);

  if (!trackId) return { bins: null, status: 'idle' };
  if (known === undefined) return { bins: null, status: 'loading' };
  if (known === null) return { bins: null, status: 'missing' };
  return { bins: known, status: 'ready' };
}
