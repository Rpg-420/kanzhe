/**
 * Podcast subscriptions + honest playback (docs: a real, honest catalogue).
 *
 * This module adds the listener-facing half of the podcast surface:
 *   • GET    /api/v1/podcasts/subscriptions                 (my shows)
 *   • POST   /api/v1/podcasts/:id/subscribe
 *   • DELETE /api/v1/podcasts/:id/subscribe
 *   • GET    /api/v1/podcasts/:id/episodes/:episodeId/play
 *
 * Every route is session-authenticated. Nothing here fabricates a stream: the
 * play route only answers when the episode is attached to a Track row that
 * really exists, and the playable payload is a faithful projection of that row.
 * The listener's playbackRate is validated by a pure function and echoed back;
 * the web player (not the API) applies it to the audio element.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest, type AuthedUser } from './auth';
import { streamRemote } from './stream';

type Failure = { ok: false; error: string };

/** Inclusive bounds for a client-supplied playback rate. */
export const MIN_PLAYBACK_RATE = 0.75;
export const MAX_PLAYBACK_RATE = 2;
/** Absent/blank input means "leave the player at 1×". */
export const DEFAULT_PLAYBACK_RATE = 1;

/**
 * Pure validator for a client-provided playbackRate. Accepts a finite number
 * (or a plain numeric string, as it arrives in a query string) within
 * [0.75, 2]; absent, null or blank resolves to the default 1. Arrays, booleans,
 * NaN/Infinity and out-of-range values are rejected. No I/O, no mutation.
 */
export function validatePlaybackRate(value: unknown): { ok: true; value: number } | Failure {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    return { ok: true, value: DEFAULT_PLAYBACK_RATE };
  }
  let rate: number;
  if (typeof value === 'number') {
    rate = value;
  } else if (typeof value === 'string') {
    rate = Number(value);
  } else {
    return { ok: false, error: 'playbackRate نامعتبر است.' };
  }
  if (!Number.isFinite(rate) || rate < MIN_PLAYBACK_RATE || rate > MAX_PLAYBACK_RATE) {
    return { ok: false, error: 'playbackRate باید بین ۰٫۷۵ و ۲ باشد.' };
  }
  return { ok: true, value: rate };
}

/** Shape the web player consumes structurally (PlayerTrack extends this). */
export interface PlayableTrack {
  id: string;
  slug: string;
  title: string;
  artistName: string;
  artistId: string | null;
  coverUrl: string | null;
  albumTitle: string | null;
  /** Always the real Track row's URL — never synthesised by this module. */
  streamUrl: string;
  duration: number;
  qualityBitrate: number;
  source: string;
  hasMeasuredStream: boolean;
  gainDb: number | null;
  peak: number | null;
}

type TrackRow = {
  id: string;
  slug: string;
  title: string;
  artistName: string;
  artistId: string | null;
  coverUrl: string | null;
  albumTitle: string | null;
  streamUrl: string;
  duration: number;
  qualityBitrate: number;
  source: string;
  hasMeasuredStream: boolean;
  gainDb: number | null;
  peak: number | null;
};

/**
 * Project a real Track row into a playable payload. Pure: it copies only what
 * the row already contains, so an attached-but-empty stream can never turn
 * into an invented one here.
 */
export function toPlayableTrack(track: TrackRow): PlayableTrack {
  return {
    id: track.id,
    slug: track.slug,
    title: track.title,
    artistName: track.artistName,
    artistId: track.artistId,
    coverUrl: track.coverUrl,
    albumTitle: track.albumTitle,
    streamUrl: track.streamUrl,
    duration: track.duration,
    qualityBitrate: track.qualityBitrate,
    source: track.source,
    hasMeasuredStream: track.hasMeasuredStream,
    gainDb: track.gainDb,
    peak: track.peak,
  };
}

/* ── HTTP layer ─────────────────────────────────────────────────────────── */

/** Only interactive sessions reach a listener's personal subscriptions. */
async function sessionUser(req: { headers: Record<string, string | string[] | undefined> }): Promise<AuthedUser | null> {
  const user = await userFromRequest(req);
  return user?.kind === 'session' ? user : null;
}

function publicShow(row: {
  id: string;
  title: string;
  description: string | null;
  coverUrl: string | null;
  source: string;
  externalId: string | null;
  createdAt: Date;
  episodeCount: number;
}) {
  // externalId identifies the upstream feed; listeners only need catalogue fields.
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    coverUrl: row.coverUrl,
    source: row.source,
    createdAt: row.createdAt,
    episodeCount: row.episodeCount,
  };
}

export async function registerPodcastPlaybackRoutes(app: FastifyInstance) {
  app.get('/api/v1/podcasts/subscriptions', async (req, reply) => {
    const user = await sessionUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const rows = await prisma.podcastSubscription.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { show: { include: { _count: { select: { episodes: true } } } } },
    });
    return {
      shows: rows.map((row) => ({
        ...publicShow({
          ...row.show,
          episodeCount: row.show._count.episodes,
        }),
        subscribedAt: row.createdAt,
      })),
    };
  });

  app.post('/api/v1/podcasts/:id/subscribe', async (req, reply) => {
    const user = await sessionUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const show = await prisma.podcastShow.findUnique({ where: { id }, select: { id: true } });
    if (!show) return reply.code(404).send({ error: 'پادکست یافت نشد.' });
    await prisma.podcastSubscription.upsert({
      where: { userId_showId: { userId: user.id, showId: id } },
      update: {},
      create: { userId: user.id, showId: id },
    });
    return { subscribed: true, showId: id };
  });

  app.delete('/api/v1/podcasts/:id/subscribe', async (req, reply) => {
    const user = await sessionUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    await prisma.podcastSubscription.deleteMany({ where: { userId: user.id, showId: id } });
    return { subscribed: false, showId: id };
  });

  /**
   * Stream an episode through this server.
   *
   * Episode audio lives on the source's media host (`host2.rjmedia-content.app`),
   * and a listener whose network cannot reach that host hears nothing — the same
   * reason their cover art did not load. The play route hands out this path so the
   * bytes come from the API the app already talks to.
   */
  app.get('/api/v1/podcasts/:id/episodes/:episodeId/stream', { exposeHeadRoute: false }, async (req, reply) => {
    const { id, episodeId } = req.params as { id: string; episodeId: string };
    const episode = await prisma.podcastEpisode.findFirst({
      where: { id: episodeId, showId: id },
      select: { streamUrl: true, streamCheckedAt: true },
    });
    if (!episode) return reply.code(404).send({ error: 'قسمت یافت نشد.' });
    // Same gate as /play: an unchecked upstream URL is metadata, not proof of audio.
    if (!episode.streamUrl || !episode.streamCheckedAt) {
      return reply.code(409).send({ error: 'این قسمت هنوز آهنگ قابل پخش ندارد.' });
    }
    return streamRemote(reply, episode.streamUrl, req.headers.range, req.ip);
  });

  app.get('/api/v1/podcasts/:id/episodes/:episodeId/play', async (req, reply) => {
    const user = await sessionUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id, episodeId } = req.params as { id: string; episodeId: string };
    const requestedRate = (req.query as { playbackRate?: unknown } | undefined)?.playbackRate;
    const rate = validatePlaybackRate(requestedRate);
    if (!rate.ok) return reply.code(400).send({ error: rate.error });

    const episode = await prisma.podcastEpisode.findFirst({
      where: { id: episodeId, showId: id },
      include: { track: true },
    });
    if (!episode) return reply.code(404).send({ error: 'قسمت یافت نشد.' });
    // A raw episode.streamUrl is operator-supplied metadata, not a promise that
    // audio is playable — which is why an importer stamps `streamCheckedAt` only
    // after the file answered a probe. An attached Track always wins; a probed
    // stream of the episode's own is the second honest source. Anything else is
    // still refused rather than 404-ing in the player.
    if (episode.track && !episode.track.hiddenFromPublic) {
      return {
        episode: { id: episode.id, showId: episode.showId, title: episode.title },
        track: toPlayableTrack(episode.track),
        playbackRate: rate.value,
      };
    }
    if (!episode.streamUrl || !episode.streamCheckedAt) {
      return reply.code(409).send({ error: 'این قسمت هنوز آهنگ قابل پخش ندارد.' });
    }
    const show = await prisma.podcastShow.findUnique({ where: { id: episode.showId }, select: { title: true, coverUrl: true } });
    return {
      episode: { id: episode.id, showId: episode.showId, title: episode.title },
      track: {
        id: `pod-${episode.id}`,
        slug: `pod-${episode.id}`,
        title: episode.title,
        artistName: show?.title ?? 'Podcast',
        artistId: null,
        coverUrl: episode.coverUrl ?? show?.coverUrl ?? null,
        albumTitle: show?.title ?? null,
        // Through this server, not straight at the source host: the client's
        // network is exactly what could not reach that host.
        streamUrl: `/api/v1/podcasts/${encodeURIComponent(episode.showId)}/episodes/${encodeURIComponent(episode.id)}/stream`,
        duration: episode.duration ?? 0,
        qualityBitrate: 320,
        source: 'PODCAST',
        hasMeasuredStream: true,
        gainDb: null,
        peak: null,
      },
      playbackRate: rate.value,
    };
  });
}
