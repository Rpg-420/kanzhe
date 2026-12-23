/**
 * Serving helpers for the Hot/CDN bridge (Phase 2).
 *
 * The rules live here so the stream gateway, the media route and the serializer
 * all agree:
 *   - Only a READY replica on a Hot backend can be served directly.
 *   - Every public Hot URL has no query string (the CDN drops queries).
 *   - Everything is gated by `mediaRouting.preferHot` + a configured base, so
 *     the default deploy behaves byte-for-byte like before.
 */
import { getMediaRouting, getPlaybackSnapshot } from '../config';
import type { MediaRouting } from '../lib/media-routing';
import { findReadyReplica } from './replicas';
import { StorageError, joinPublicUrl } from './types';

/** Backends that may serve playback directly (private S3 / upload.am never do). */
export const HOT_SERVING_BACKENDS = ['ftp-hot'];

/** Build a cache-safe public URL from a base + content-addressed key. */
export function playbackUrlFromReplica(base: string | null | undefined, key: string | null | undefined): string | null {
  if (!base || !key) return null;
  try {
    const url = joinPublicUrl(base, key);
    return url.includes('?') ? null : url;
  } catch (err) {
    if (err instanceof StorageError) return null;
    throw err;
  }
}

/** The Hot base for 302/playbackUrl, from Config first then env snapshot. */
export function hotBaseFor(routing: MediaRouting): string | null {
  if (routing.hotBase) return routing.hotBase;
  return getPlaybackSnapshot().hotBase;
}

/** True when the bridge is explicitly switched on and a Hot base is known. */
export function hotServingConfigured(routing: MediaRouting): boolean {
  return routing.preferHot === true && hotBaseFor(routing) !== null;
}

/**
 * Resolve the Hot URL for a media object, or null when the bridge is off, the
 * object has no READY Hot replica, or no base is configured.
 */
export async function hotUrlForObject(objectId: string | null | undefined): Promise<string | null> {
  if (!objectId) return null;
  const routing = await getMediaRouting();
  if (!hotServingConfigured(routing)) return null;
  const replica = await findReadyReplica(objectId, HOT_SERVING_BACKENDS);
  if (!replica) return null;
  return playbackUrlFromReplica(hotBaseFor(routing), replica.key);
}

