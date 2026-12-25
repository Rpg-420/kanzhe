'use client';
import type { PlayerTrack } from './player';
import { resolveTrackSource, routingOrDefault } from './media-routing';
import { API } from './api';

export interface SavedAudio {
  id: string; title: string; url: string;
  artistName?: string; duration?: number; coverUrl?: string;
  streamUrl?: string; track?: PlayerTrack;
}
export function savedAudio(): SavedAudio[] {
  try {
    const rows = JSON.parse(localStorage.getItem('jm_pins') ?? '[]');
    return Array.isArray(rows)
      ? (rows as SavedAudio[]).filter((p) => p && typeof p.id === 'string' && typeof p.url === 'string')
      : [];
  } catch { return []; }
}
export function pinnedSource(id: string): string | null { return savedAudio().find((p) => p.id === id)?.url ?? null; }
/**
 * Playable queue rows rebuilt from `jm_pins`. Older pins only stored `{id,title,url}`,
 * so the sparse fields are filled from the local cache URL rather than dropped:
 * the deck plays the pinned URL straight from the service-worker cache.
 */
export function offlineQueue(pins: SavedAudio[] = savedAudio()): PlayerTrack[] {
  return pins.map((p) => {
    const base = p.track;
    return {
      ...(base ?? {}),
      id: p.id,
      title: p.title || base?.title || 'بی‌نام',
      artistName: p.artistName ?? base?.artistName ?? '',
      duration: p.duration ?? base?.duration ?? 0,
      coverUrl: p.coverUrl ?? base?.coverUrl ?? null,
      streamUrl: p.url,
    } as PlayerTrack;
  });
}
export async function pinAudio(track: PlayerTrack, signal?: AbortSignal): Promise<SavedAudio> {
  if (!navigator.serviceWorker) throw new Error('Offline service unavailable');
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Offline service not ready')), 5000)),
  ]);
  const worker = navigator.serviceWorker.controller ?? registration.active;
  if (!worker) throw new Error('Offline service not ready');
  // Pins are cached same-origin by the service worker, so they stay on the
  // gateway even when the Hot bridge would send live playback to the CDN.
  const url = new URL(resolveTrackSource(track, routingOrDefault(), API, { preferGateway: true }), window.location.origin).href;
  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel();
    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => finish(new Error('Offline download timeout')), 180_000);
    const cancel = () => { worker.postMessage({ type: 'jm-cancel-pin', url, requestId }); finish(new Error('Offline download cancelled')); };
    const finish = (err?: Error) => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); channel.port1.close(); if (err) reject(err); else resolve(); };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) { cancel(); return; }
    channel.port1.onmessage = (event) => { if (event.data?.ok) finish(); else finish(new Error(event.data?.error ?? 'Offline download failed')); };
    worker.postMessage({ type: 'jm-pin', url, requestId }, [channel.port2]);
  });
  // A successful worker acknowledgement is the commit, not a queued message.
  // Keep the complete playback metadata so the offline library can rebuild a
  // real queue on a cold start (not just a list of titles).
  const fullTrack: PlayerTrack = {
    ...track,
    streamUrl: track.streamUrl || url,
    artistName: track.artistName ?? '',
    duration: track.duration ?? 0,
    coverUrl: track.coverUrl ?? null,
  };
  const entry: SavedAudio = {
    id: track.id,
    title: track.title,
    url,
    streamUrl: fullTrack.streamUrl,
    artistName: fullTrack.artistName,
    duration: fullTrack.duration,
    coverUrl: fullTrack.coverUrl ?? undefined,
    track: fullTrack,
  };
  const previous = savedAudio();
  localStorage.setItem('jm_pins', JSON.stringify([...previous.filter((p) => p.id !== track.id), entry]));
  window.dispatchEvent(new Event('jm-pins-changed'));
  return entry;
}
/**
 * Drop pin metadata whose audio is no longer in the worker's media cache
 * (evicted by the size ceiling or cleared by the browser). If the cache itself
 * is not visible from this context we keep the metadata untouched rather than
 * mistaking "cannot read" for "not downloaded".
 */
export async function reconcileAudio(): Promise<SavedAudio[]> {
  const previous = savedAudio();
  if (typeof caches === 'undefined') return previous;
  let exists = false;
  try { exists = await caches.has('jm-media'); } catch { return previous; }
  if (!exists) return previous;
  const cache = await caches.open('jm-media');
  const rows = await Promise.all(previous.map(async (pin) => (await cache.match(pin.url)) ? pin : null));
  const ready = rows.filter((pin): pin is SavedAudio => pin !== null);
  if (ready.length !== previous.length) {
    try { localStorage.setItem('jm_pins', JSON.stringify(ready)); } catch { return ready; }
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('jm-pins-changed'));
  }
  return ready;
}
