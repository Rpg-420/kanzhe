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
import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import { requirePermission } from './acl';
import { safeFetch, ResponseTooLargeError } from './lib/safe-fetch';
import { assertPublicRedirect, assertPublicUrl } from './lib/url-guard';
import { auditFromReq } from './audit';
import { pageOffset } from './lib';

/** The permission module that gates the whole podcast admin surface. */
export const PODCAST_MODULE = 'ingest' as const;
export const DEFAULT_PODCAST_SOURCE = 'ITUNES';

/** A podcast episode must have an attached Track or a successful media probe. */
const PLAYABLE_SHOW_WHERE = {
  episodes: { some: { OR: [
    { trackId: { not: null }, track: { hiddenFromPublic: false } },
    { streamUrl: { not: null }, NOT: { streamUrl: '' }, streamCheckedAt: { not: null } },
  ] } },
} satisfies Prisma.PodcastShowWhereInput;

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

/* ── pure RSS feed parsing ──────────────────────────────────────────────── */

export function cleanXmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

export function parseDurationSeconds(raw: string): number | undefined {
  const text = raw.trim();
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }
  const parts = text.split(':').map((p) => Number(p));
  if (parts.length === 2 && parts.every((p) => Number.isFinite(p) && p >= 0)) {
    return Math.round(parts[0] * 60 + parts[1]);
  }
  if (parts.length === 3 && parts.every((p) => Number.isFinite(p) && p >= 0)) {
    return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }
  return undefined;
}

export function parsePodcastRss(xmlText: string, feedUrl: string): { show: ShowInput; episodes: EpisodeInput[] } {
  const channelMatch = xmlText.match(/<channel[\s\S]*?<\/channel>/i);
  const channelText = channelMatch ? channelMatch[0] : xmlText;

  const firstItemIdx = channelText.indexOf('<item');
  const showHead = firstItemIdx > 0 ? channelText.slice(0, firstItemIdx) : channelText;

  const showTitleMatch = showHead.match(/<title>([\s\S]*?)<\/title>/i);
  const showTitle = showTitleMatch ? cleanXmlText(showTitleMatch[1]) : 'Untitled Podcast';

  const showDescMatch = showHead.match(/<description>([\s\S]*?)<\/description>/i);
  const showDescription = showDescMatch ? cleanXmlText(showDescMatch[1]) : undefined;

  const showImageMatch =
    showHead.match(/<itunes:image[^>]+href=["']([^"']+)["']/i) ||
    showHead.match(/<image>[\s\S]*?<url>([\s\S]*?)<\/url>/i);
  const showCoverUrl = showImageMatch ? cleanXmlText(showImageMatch[1]) : undefined;

  const show: ShowInput = {
    title: showTitle,
    description: showDescription || undefined,
    coverUrl: showCoverUrl || undefined,
    source: 'RSS',
    externalId: feedUrl,
  };

  const episodes: EpisodeInput[] = [];
  const itemMatches = channelText.matchAll(/<item[\s\S]*?<\/item>/gi);

  for (const match of itemMatches) {
    const itemXml = match[0];
    const titleMatch = itemXml.match(/<title>([\s\S]*?)<\/title>/i);
    if (!titleMatch) continue;
    const title = cleanXmlText(titleMatch[1]);
    if (!title) continue;

    const descMatch =
      itemXml.match(/<description>([\s\S]*?)<\/description>/i) ||
      itemXml.match(/<itunes:summary>([\s\S]*?)<\/itunes:summary>/i);
    const description = descMatch ? cleanXmlText(descMatch[1]) : undefined;

    const pubDateMatch = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    let publishedAt: Date | undefined;
    if (pubDateMatch) {
      const ms = Date.parse(cleanXmlText(pubDateMatch[1]));
      if (!Number.isNaN(ms)) publishedAt = new Date(ms);
    }

    const enclosureMatch = itemXml.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
    const streamUrl = enclosureMatch ? enclosureMatch[1].trim() : undefined;

    const guidMatch = itemXml.match(/<guid[^>]*>([\s\S]*?)<\/guid>/i);
    const externalId = guidMatch ? cleanXmlText(guidMatch[1]) : (streamUrl || undefined);

    const durationMatch = itemXml.match(/<itunes:duration>([\s\S]*?)<\/itunes:duration>/i);
    const duration = durationMatch ? parseDurationSeconds(cleanXmlText(durationMatch[1])) : undefined;

    const imgMatch = itemXml.match(/<itunes:image[^>]+href=["']([^"']+)["']/i);
    const coverUrl = imgMatch ? cleanXmlText(imgMatch[1]) : (showCoverUrl || undefined);

    episodes.push({
      title,
      description: description || undefined,
      publishedAt,
      streamUrl,
      externalId,
      duration,
      coverUrl,
    });
  }

  return { show, episodes };
}

/* ── HTTP layer ─────────────────────────────────────────────────────────── */

function isUniqueViolation(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002';
}

export function publicShow(row: {
  id: string;
  title: string;
  description: string | null;
  coverUrl: string | null;
  source: string;
  externalId: string | null;
  createdAt: Date;
  episodeCount: number;
}) {
  // externalId is the upstream feed URL for RSS shows; keep it internal.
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

/**
 * Shows for the listener catalogue.
 *
 * `onlyPlayable` hides a show whose episodes have no attached Track and have
 * never passed their own stream probe. A raw URL is operator metadata, not
 * proof that a listener can play it. The admin list passes `false` and still
 * sees all shows for repair.
 */
async function listShows(onlyPlayable = true, take = 200, skip = 0, includeExternalId = false) {
  const rows = await prisma.podcastShow.findMany({
    ...(onlyPlayable ? { where: PLAYABLE_SHOW_WHERE } : {}),
    include: { _count: { select: { episodes: onlyPlayable ? { where: PLAYABLE_SHOW_WHERE.episodes.some } : true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take,
    skip,
  });
  return rows.map((row) => {
    const base = publicShow({ ...row, episodeCount: row._count.episodes });
    return includeExternalId ? { ...base, externalId: row.externalId } : base;
  });
}

/**
 * Stable dedupe key for one feed episode. An episode with no <guid> used to fall
 * through to a plain create(), so re-importing the same feed stacked another copy
 * every time. The enclosure URL is stable across fetches, so it becomes the
 * synthetic key when the feed publishes no guid; title+date is the last resort.
 */
export function stableEpisodeExternalId(ep: {
  externalId?: string;
  streamUrl?: string;
  title?: string;
  publishedAt?: Date | string | null;
}): string {
  const guid = ep.externalId?.trim();
  if (guid) return guid;
  if (ep.streamUrl?.trim()) return `url:${ep.streamUrl.trim()}`;
  return `ep:${ep.title ?? 'episode'}|${ep.publishedAt ?? ''}`;
}

/**
 * Fetch an RSS feed through the SSRF-guarded egress, following up to four
 * redirects manually and re-checking every hop. Mirrors `probeStreamDetails`.
 */
async function fetchPodcastFeed(feedUrl: string): Promise<Response> {
  let current = await assertPublicUrl(feedUrl);
  for (let hop = 0; hop <= 4; hop += 1) {
    const res = await safeFetch(current, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'KanzheRadio/0.6 (+self-hosted)',
        Accept: 'application/rss+xml, application/xml, text/xml, */*',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      if (!location) throw new Error('redirect without a target');
      current = await assertPublicRedirect(current, location);
      continue;
    }
    return res;
  }
  throw new Error('too many redirects');
}

type RssIngestResult =
  | {
    ok: true;
    show: { id: string; title: string; description: string | null; coverUrl: string | null; source: string; externalId: string | null; createdAt: Date };
    importedEpisodes: number;
    totalEpisodes: number;
  }
  | { ok: false; status: number; error: string };

/**
 * Fetch, parse and upsert one RSS feed — shared by the "import URL" form and the
 * per-show "re-feed now" button so a refresh cannot drift from the first import.
 * Re-importing is idempotent: the show upserts on its feed URL and each episode
 * on its stable dedupe key, clearing `streamCheckedAt` so a changed media URL is
 * never trusted until it is probed again.
 */
async function ingestRssFeed(cleanFeedUrl: string): Promise<RssIngestResult> {
  let res: Response;
  try {
    res = await fetchPodcastFeed(cleanFeedUrl);
  } catch (err: unknown) {
    if (err instanceof ResponseTooLargeError) {
      return { ok: false, status: 422, error: 'حجم فید بیش از حد مجاز است.' };
    }
    return { ok: false, status: 422, error: `دریافت فید ناموفق بود: ${(err as Error)?.message}` };
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, status: 422, error: `پاسخ فید نامعتبر بود (کد وضعیت: ${res.status}).` };
  }

  let xml: string;
  try {
    xml = await res.text();
  } catch (err: unknown) {
    await res.body?.cancel().catch(() => undefined);
    if (err instanceof ResponseTooLargeError) {
      return { ok: false, status: 422, error: 'حجم فید بیش از حد مجاز است.' };
    }
    return { ok: false, status: 422, error: `دریافت فید ناموفق بود: ${(err as Error)?.message}` };
  }
  const { show: showInput, episodes: episodeInputs } = parsePodcastRss(xml, cleanFeedUrl);
  const safeHttpUrl = (raw?: string | null): string | null => {
    if (!raw) return null;
    try {
      const u = new URL(raw);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
    } catch {
      return null;
    }
  };
  showInput.coverUrl = safeHttpUrl(showInput.coverUrl) ?? undefined;
  for (const ep of episodeInputs) {
    ep.coverUrl = safeHttpUrl(ep.coverUrl) ?? undefined;
    ep.streamUrl = safeHttpUrl(ep.streamUrl) ?? undefined;
  }

  // Upsert the show by externalId (feedUrl)
  const show = await prisma.podcastShow.upsert({
    where: { externalId: cleanFeedUrl },
    create: showInput,
    update: {
      title: showInput.title,
      description: showInput.description,
      coverUrl: showInput.coverUrl,
    },
  });

  let importedCount = 0;
  for (const ep of episodeInputs) {
    const externalId = stableEpisodeExternalId(ep);
    await prisma.podcastEpisode.upsert({
      where: { showId_externalId: { showId: show.id, externalId } },
      create: { showId: show.id, ...ep, externalId },
      update: {
        title: ep.title,
        description: ep.description,
        publishedAt: ep.publishedAt,
        duration: ep.duration,
        streamUrl: ep.streamUrl,
        coverUrl: ep.coverUrl,
        // A changed (or refreshed) feed URL invalidates the old probe
        // stamp; playback/listing stay honest until the new URL is probed.
        streamCheckedAt: null,
      },
    });
    importedCount += 1;
  }

  return { ok: true, show, importedEpisodes: importedCount, totalEpisodes: episodeInputs.length };
}

export async function registerPodcastRoutes(app: FastifyInstance) {
  /* Public catalogue — no permission needed to read the published catalogue. */

  app.get('/api/v1/podcasts', async (req) => {
    // The list used to stop silently at 200 with no paging: a catalogue with 300
    // shows hid 100 of them and no client could tell.
    const { limit, offset } = (req.query ?? {}) as { limit?: string | number; offset?: string | number };
    const take = Math.min(Math.max(Math.trunc(Number(limit)) || 100, 1), 200);
    const skip = pageOffset(offset);
    const [shows, total] = await Promise.all([
      listShows(true, take, skip),
      prisma.podcastShow.count({ where: PLAYABLE_SHOW_WHERE }),
    ]);
    return { shows, total, limit: take, offset: skip };
  });

  app.get('/api/v1/podcasts/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const show = await prisma.podcastShow.findUnique({ where: { id } });
    if (!show) return reply.code(404).send({ error: 'پادکست یافت نشد.' });
    const rows = await prisma.podcastEpisode.findMany({
      where: { showId: id, ...PLAYABLE_SHOW_WHERE.episodes.some },
      include: { track: { select: { id: true, hiddenFromPublic: true } } },
    });
    // The upstream media URL is an implementation detail: handing it out lets a
    // client stream straight from the source and skip the proxy (bandwidth, and
    // the source's own referrer rules). Clients get the path they should use and a
    // single `playable` flag instead of the probe bookkeeping.
    const episodes = orderEpisodes(rows).map((row) => ({
      id: row.id,
      showId: row.showId,
      title: row.title,
      description: row.description,
      publishedAt: row.publishedAt,
      duration: row.duration,
      coverUrl: row.coverUrl,
      playable: Boolean((row.track && !row.track.hiddenFromPublic) || (row.streamUrl && row.streamCheckedAt)),
      streamPath: row.track && !row.track.hiddenFromPublic
        ? `/api/v1/stream/${encodeURIComponent(row.track.id)}`
        : row.streamUrl && row.streamCheckedAt ? `/api/v1/podcasts/${encodeURIComponent(id)}/episodes/${encodeURIComponent(row.id)}/stream` : null,
    }));
    return { show: publicShow({ ...show, episodeCount: rows.length }), episodes };
  });

  /* Admin read — one guarded call for the management screen. */
  app.get('/api/v1/admin/podcasts', async (req, reply) => {
    if (!(await requirePermission(req, PODCAST_MODULE, 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const shows = await listShows(false, 200, 0, true);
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

  app.post('/api/v1/admin/podcasts/import-rss', async (req, reply) => {
    if (!(await requirePermission(req, PODCAST_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { feedUrl } = (req.body ?? {}) as { feedUrl?: string };
    if (typeof feedUrl !== 'string' || !feedUrl.trim()) {
      return reply.code(400).send({ error: 'آدرس فید RSS الزامی است.' });
    }
    const out = await ingestRssFeed(feedUrl.trim());
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return { show: out.show, importedEpisodes: out.importedEpisodes, totalEpisodes: out.totalEpisodes };
  });

  /**
   * Re-feed one RSS show now (docs/ADMIN.md roadmap: "podcast re-feed now").
   * The feed URL was stored as `externalId` when the show was imported; a show
   * without an http(s) feed URL is rejected instead of pretending to refresh.
   */
  app.post('/api/v1/admin/podcasts/:id/refetch', async (req, reply) => {
    if (!(await requirePermission(req, PODCAST_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const show = await prisma.podcastShow.findUnique({
      where: { id },
      select: { id: true, externalId: true },
    });
    if (!show) return reply.code(404).send({ error: 'پادکست یافت نشد.' });
    const feedUrl = show.externalId?.trim() ?? '';
    if (!/^https?:\/\//i.test(feedUrl)) {
      return reply.code(400).send({ error: 'این پادکست فید RSS قابل بازخوانی ندارد.' });
    }
    const out = await ingestRssFeed(feedUrl);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    await auditFromReq(req, 'podcast.refetch', { type: 'podcast', id: show.id }, undefined, {
      importedEpisodes: out.importedEpisodes,
      totalEpisodes: out.totalEpisodes,
    });
    return { show: out.show, importedEpisodes: out.importedEpisodes, totalEpisodes: out.totalEpisodes };
  });
}
