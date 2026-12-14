/**
 * Real offline manifests for podcast episodes, built on the existing PWA pin
 * pipeline (see apps/web/public/sw.js and the `jm_pins` logic in
 * apps/web/app/page.tsx — neither is modified here).
 *
 * The service worker caches audio ONLY through the same-origin proxy paths it
 * intercepts (`/api/v1/media/…` and `/api/v1/stream/…`), and the web pin helper
 * always pins `streamProxyUrl(track.id, API)`. So an episode is offline-able
 * only when it is attached to a real Track whose stored `streamUrl` can be
 * relayed by `/api/v1/stream/:id`. A raw `episode.streamUrl` is operator
 * metadata and is never trusted as a playable/offline source.
 *
 * Nothing here downloads audio or invents a stream: the manifest just names
 * the proxy paths the web page should hand to the existing `jm-pin` message.
 */
import { streamProxyPath } from '@jamiomusic/core';
import type { FastifyInstance } from 'fastify';
import { userFromRequest, type AuthedUser } from './auth';
import { prisma } from './db';

/** Local imports are stored under this prefix and read straight off disk. */
const LOCAL_MEDIA_PREFIX = '/api/v1/media/';

/**
 * Pure, synchronous proxyability check for a stored Track streamUrl.
 *
 * `/api/v1/stream/:id` can relay exactly two shapes: a local media path (read
 * from disk) or an absolute http(s) URL (fetched through the SSRF guard).
 * Everything else — empty, `data:`, `blob:`, `file:`, protocol-relative and
 * bare relative paths — cannot be fetched by that gateway, so pinning it would
 * only ever produce a broken offline entry. DNS/SSRF reachability is checked by
 * the gateway at fetch time; this predicate is deliberately I/O-free.
 */
export function isProxyableStreamUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const url = value.trim();
  if (!url) return false;
  if (url.startsWith(LOCAL_MEDIA_PREFIX)) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Exactly the shape page.tsx stores in `jm_pins` and sends as a `jm-pin`. */
export interface OfflinePin {
  /** The Track id — the pin key; page.tsx rebuilds `pinUrl` from this id. */
  id: string;
  /** Human label for the offline list (the episode title). */
  title: string;
  /** Same-origin proxy PATH; the web resolves it against the API origin. */
  url: string;
}

export interface PodcastOfflineManifest {
  showId: string;
  pins: OfflinePin[];
}

/** The minimal row shape needed to decide whether an episode is offline-able. */
export interface OfflineManifestRow {
  episode: {
    id: string;
    showId: string;
    title: string;
  };
  /** null when the episode has no attached Track row. */
  track: {
    id: string;
    title: string;
    streamUrl: string;
  } | null;
}

/**
 * Map attached, playable episodes to the PWA pin payload. Pure: no I/O, no
 * mutation of `rows`, and repeated calls with the same input agree. Episodes
 * without an attached Track, or whose Track stream is not proxyable, are
 * omitted; two episodes sharing a Track produce one pin.
 */
export function buildPodcastOfflineManifest(rows: readonly OfflineManifestRow[]): PodcastOfflineManifest {
  const pins: OfflinePin[] = [];
  const seen = new Set<string>();
  let showId = '';

  for (const row of rows) {
    if (!showId) showId = row.episode.showId;
    const track = row.track;
    if (!track) continue;
    if (!isProxyableStreamUrl(track.streamUrl)) continue;
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    pins.push({
      id: track.id,
      title: row.episode.title,
      url: streamProxyPath(track.id),
    });
  }

  return { showId, pins };
}

/* ── HTTP layer ─────────────────────────────────────────────────────────── */

/** Only interactive sessions reach a listener's personal offline manifest. */
async function sessionUser(req: { headers: Record<string, string | string[] | undefined> }): Promise<AuthedUser | null> {
  const user = await userFromRequest(req);
  return user?.kind === 'session' ? user : null;
}

export async function registerPodcastOfflineRoutes(app: FastifyInstance) {
  app.get('/api/v1/podcasts/:id/offline-manifest', async (req, reply) => {
    const user = await sessionUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };

    const show = await prisma.podcastShow.findUnique({ where: { id }, select: { id: true } });
    if (!show) return reply.code(404).send({ error: 'پادکست یافت نشد.' });

    const episodes = await prisma.podcastEpisode.findMany({
      // A quarantined episode's track is unplayable, and the manifest is what
      // the client downloads: an unbounded list also meant a 500-episode show
      // loaded every full track row for one pin request.
      where: { showId: id, OR: [{ track: null }, { track: { hiddenFromPublic: false } }] },
      include: { track: true },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });

    const manifest = buildPodcastOfflineManifest(episodes.map((episode) => ({
      episode: { id: episode.id, showId: episode.showId, title: episode.title },
      track: episode.track
        ? { id: episode.track.id, title: episode.track.title, streamUrl: episode.track.streamUrl }
        : null,
    })));

    // The requested id is authoritative even when the show has no episodes.
    return { showId: id, pins: manifest.pins };
  });
}
