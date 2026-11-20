/**
 * Podcast show/episode catalogue (docs: a real, honest catalogue).
 *
 * The rules that matter are pure and live in the validators + `orderEpisodes`
 * below, so they can be unit-tested without a database. The HTTP layer only
 * persists what those helpers already cleared:
 *   • public reads  — GET /api/v1/podcasts, GET /api/v1/podcasts/:id
 *   • admin reads   — GET /api/v1/admin/podcasts            (ingest:read)
 *   • admin writes  — create show, create episode, attach track (ingest:write)
 *
 * Nothing here fabricates a stream. An episode may only be linked to a Track
 * that actually exists in the database; a raw `streamUrl` is stored exactly as
 * supplied by the operator, never invented by this module.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';

/** The permission module that gates the whole podcast admin surface. */
export const PODCAST_MODULE = 'ingest' as const;
export const DEFAULT_PODCAST_SOURCE = 'ITUNES';

/* ── pure input validation ──────────────────────────────────────────────── */

type Failure = { ok: false; error: string };

export interface ShowInput {
  title: string;
  description?: string;
  coverUrl?: string;
  source: string;
  externalId?: string;
}

export interface EpisodeInput {
  title: string;
  description?: string;
  publishedAt?: Date;
  duration?: number;
  coverUrl?: string;
  streamUrl?: string;
  trackId?: string;
  externalId?: string;
}

export interface AttachInput {
  trackId: string;
}

/** Non-empty string field: trim it, or omit it when blank/absent. */
function optionalText(body: Record<string, unknown>, key: string): { value?: string; error?: string } {
  const raw = body[key];
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'string') return { error: `${key} باید رشته باشد.` };
  const text = raw.trim();
  return text === '' ? {} : { value: text };
}

function requiredText(body: Record<string, unknown>, key: string, label: string): { value?: string; error?: string } {
  const raw = body[key];
  if (typeof raw !== 'string' || raw.trim() === '') return { error: `${label} الزامی است.` };
  return { value: raw.trim() };
}

/** Validate a new show. Pure: no I/O, injectable nothing. */
export function validateShowInput(body: unknown): { ok: true; value: ShowInput } | Failure {
  const b = (body ?? {}) as Record<string, unknown>;
  const title = requiredText(b, 'title', 'عنوان');
  if (!title.value) return { ok: false, error: title.error ?? 'عنوان الزامی است.' };

  const description = optionalText(b, 'description');
  if (description.error) return { ok: false, error: description.error };
  const coverUrl = optionalText(b, 'coverUrl');
  if (coverUrl.error) return { ok: false, error: coverUrl.error };
  const externalId = optionalText(b, 'externalId');
  if (externalId.error) return { ok: false, error: externalId.error };

  let source = DEFAULT_PODCAST_SOURCE;
  if (b.source !== undefined && b.source !== null && b.source !== '') {
    if (typeof b.source !== 'string' || b.source.trim() === '') {
      return { ok: false, error: 'source باید رشته باشد.' };
    }
    source = b.source.trim();
  }

  const value: ShowInput = { title: title.value, source };
  if (description.value !== undefined) value.description = description.value;
  if (coverUrl.value !== undefined) value.coverUrl = coverUrl.value;
  if (externalId.value !== undefined) value.externalId = externalId.value;
  return { ok: true, value };
}

/**
 * Validate a new episode. Optional fields are omitted from `value` when absent
 * so an upsert's `update` branch leaves them untouched instead of clearing them.
 * `publishedAt` accepts a Date or an ISO-ish string; `duration` is a whole,
 * non-negative number of seconds.
 */
export function validateEpisodeInput(body: unknown): { ok: true; value: EpisodeInput } | Failure {
  const b = (body ?? {}) as Record<string, unknown>;
  const title = requiredText(b, 'title', 'عنوان');
  if (!title.value) return { ok: false, error: title.error ?? 'عنوان الزامی است.' };

  const value: EpisodeInput = { title: title.value };

  const description = optionalText(b, 'description');
  if (description.error) return { ok: false, error: description.error };
  if (description.value !== undefined) value.description = description.value;

  for (const key of ['coverUrl', 'streamUrl', 'trackId', 'externalId'] as const) {
    const parsed = optionalText(b, key);
    if (parsed.error) return { ok: false, error: parsed.error };
    if (parsed.value !== undefined) value[key] = parsed.value;
  }

  const rawPublished = b.publishedAt;
  if (rawPublished !== undefined && rawPublished !== null && rawPublished !== '') {
    let published: Date | null = null;
    if (rawPublished instanceof Date) {
      published = Number.isNaN(rawPublished.getTime()) ? null : rawPublished;
    } else if (typeof rawPublished === 'string') {
      const ms = Date.parse(rawPublished);
      published = Number.isNaN(ms) ? null : new Date(ms);
    }
    if (!published) return { ok: false, error: 'publishedAt معتبر نیست.' };
    value.publishedAt = published;
  }

  const rawDuration = b.duration;
  if (rawDuration !== undefined && rawDuration !== null && rawDuration !== '') {
    if (typeof rawDuration !== 'number' || !Number.isFinite(rawDuration) || !Number.isInteger(rawDuration) || rawDuration < 0) {
      return { ok: false, error: 'duration باید عدد صحیح غیرمنفی باشد.' };
    }
    value.duration = rawDuration;
  }

  return { ok: true, value };
}

/** Validate the attach payload. A track id must be a real, non-empty string. */
export function validateAttachInput(body: unknown): { ok: true; value: AttachInput } | Failure {
  const b = (body ?? {}) as Record<string, unknown>;
  const trackId = requiredText(b, 'trackId', 'شناسه آهنگ');
  if (!trackId.value) return { ok: false, error: trackId.error ?? 'شناسه آهنگ الزامی است.' };
  return { ok: true, value: { trackId: trackId.value } };
}

/* ── pure episode ordering ──────────────────────────────────────────────── */

export interface EpisodeForOrdering {
  publishedAt: Date | string | null;
  createdAt?: Date | string | null;
  id?: string;
}

function time(value: Date | string | null | undefined): number {
  if (value === null || value === undefined) return Number.NEGATIVE_INFINITY;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/**
 * Newest-episodes-first, with undated episodes last. Ties break on `createdAt`
 * (also descending) and finally on original position, so the result is stable
 * and never depends on database row order. The input is never mutated.
 */
export function orderEpisodes<T extends EpisodeForOrdering>(rows: readonly T[]): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const ap = time(a.row.publishedAt);
      const bp = time(b.row.publishedAt);
      if (ap !== bp) return bp - ap; // desc; equal incl. both -Infinity falls through
      const ac = time(a.row.createdAt);
      const bc = time(b.row.createdAt);
      if (ac !== bc) return bc - ac;
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

/* ── HTTP layer ─────────────────────────────────────────────────────────── */

function isUniqueViolation(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002';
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
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    coverUrl: row.coverUrl,
    source: row.source,
    externalId: row.externalId,
    createdAt: row.createdAt,
    episodeCount: row.episodeCount,
  };
}

async function listShows() {
  const rows = await prisma.podcastShow.findMany({
    include: { _count: { select: { episodes: true } } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return rows.map((row) => publicShow({ ...row, episodeCount: row._count.episodes }));
}

export async function registerPodcastRoutes(app: FastifyInstance) {
  /* Public catalogue — no permission needed to read the published catalogue. */

  app.get('/api/v1/podcasts', async () => {
    return { shows: await listShows() };
  });

  app.get('/api/v1/podcasts/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const show = await prisma.podcastShow.findUnique({ where: { id } });
    if (!show) return reply.code(404).send({ error: 'پادکست یافت نشد.' });
    const rows = await prisma.podcastEpisode.findMany({ where: { showId: id } });
    return { show, episodes: orderEpisodes(rows) };
  });

  /* Admin read — one guarded call for the management screen. */
  app.get('/api/v1/admin/podcasts', async (req, reply) => {
    if (!(await requirePermission(req, PODCAST_MODULE, 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const shows = await listShows();
    const rows = await prisma.podcastEpisode.findMany({ take: 1000 });
    return { shows, episodes: orderEpisodes(rows) };
  });

  /* Admin writes — all gated by ingest:write. */

  app.post('/api/v1/admin/podcasts', async (req, reply) => {
    if (!(await requirePermission(req, PODCAST_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const parsed = validateShowInput(req.body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    try {
      const show = await prisma.podcastShow.create({ data: parsed.value });
      return reply.code(201).send({ show });
    } catch (error) {
      if (isUniqueViolation(error)) return reply.code(409).send({ error: 'شناسه خارجی تکراری است.' });
      throw error;
    }
  });

  app.post('/api/v1/admin/podcasts/:id/episodes', async (req, reply) => {
    if (!(await requirePermission(req, PODCAST_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id: showId } = req.params as { id: string };
    const parsed = validateEpisodeInput(req.body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    const show = await prisma.podcastShow.findUnique({ where: { id: showId }, select: { id: true } });
    if (!show) return reply.code(404).send({ error: 'پادکست یافت نشد.' });

    // Never attach a fabricated track: the referenced Track must really exist.
    if (parsed.value.trackId) {
      const track = await prisma.track.findUnique({ where: { id: parsed.value.trackId }, select: { id: true } });
      if (!track) return reply.code(404).send({ error: 'آهنگ یافت نشد.' });
    }

    const externalId = parsed.value.externalId;
    const episode = externalId
      ? await prisma.podcastEpisode.upsert({
          where: { showId_externalId: { showId, externalId } },
          create: { showId, ...parsed.value },
          update: parsed.value,
        })
      : await prisma.podcastEpisode.create({ data: { showId, ...parsed.value } });
    return reply.code(201).send({ episode });
  });

  app.patch('/api/v1/admin/podcasts/episodes/:id/attach', async (req, reply) => {
    if (!(await requirePermission(req, PODCAST_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const parsed = validateAttachInput(req.body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    const episode = await prisma.podcastEpisode.findUnique({ where: { id }, select: { id: true } });
    if (!episode) return reply.code(404).send({ error: 'قسمت یافت نشد.' });
    // A Track row's streamUrl is non-null by schema; existence is the guarantee
    // that we are attaching a real, playable track rather than inventing one.
    const track = await prisma.track.findUnique({ where: { id: parsed.value.trackId }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'آهنگ یافت نشد.' });
    const updated = await prisma.podcastEpisode.update({ where: { id }, data: { trackId: track.id } });
    return { episode: updated };
  });
}
