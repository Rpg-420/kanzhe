'use client';
import type { PlayerTrack } from './player';
import { resolveTrackSource, routingOrDefault } from './media-routing';
import { API } from './api';

export interface SavedAudio { id: string; title: string; url: string; streamUrl?: string; track?: PlayerTrack }
export function savedAudio(): SavedAudio[] {
  try { const rows = JSON.parse(localStorage.getItem('jm_pins') ?? '[]'); return Array.isArray(rows) ? rows : []; } catch { return []; }
}
export function pinnedSource(id: string): string | null { return savedAudio().find((p) => p.id === id)?.url ?? null; }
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
  const entry = { id: track.id, title: track.title, streamUrl: track.streamUrl, url, track };
  const previous = savedAudio();
  localStorage.setItem('jm_pins', JSON.stringify([...previous.filter((p) => p.id !== track.id), entry]));
  window.dispatchEvent(new Event('jm-pins-changed'));
  return entry;
}
export async function reconcileAudio(): Promise<SavedAudio[]> {
  const cache = await caches.open('jm-media');
  const rows = await Promise.all(savedAudio().map(async (pin) => await cache.match(pin.url) ? pin : null));
  const ready = rows.filter((pin): pin is SavedAudio => pin !== null);
  localStorage.setItem('jm_pins', JSON.stringify(ready));
  return ready;
}
