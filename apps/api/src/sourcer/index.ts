/**
 * sourcer — the ingest runners.
 *
 * The registry and the pure parsing live in `@jamiomusic/sourcer`; this file
 * owns the side effects: the ingest gate (probeStream) verifies the stream
 * before anything is stored, and every run writes an IngestJob ledger row the
 * admin dashboard reads — measured state, never silence.
 */
import { prisma } from '../db';
import { probeStream, slugify } from '../lib';
import { fetchHtml } from './fetch-html';
import { buildTrackSearchText } from '../lib/search-core';
import { fulfilDownloadTasks } from '../downloads';
import { dispatchWebhooks } from '../webhooks';
import {
  SOURCES,
  rjStream,
  extractMp3s,
  extractPostLinks,
  ogImage,
  guessFormat,
  pickBestVariant,
  parseRadioJavanPost,
  safeDecode,
  songKey,
  splitArtistTitle,
  type SourceDef,
} from '@jamiomusic/sourcer';
import { CircuitBreakerRegistry, type CircuitSnapshot } from '@jamiomusic/sourcer';
import type { FastifyInstance } from 'fastify';
import { requirePermission } from '../acl';

export { SOURCES, rjStream };
export type { SourceDef };

/* ── fetch ── */
// SSRF-safe HTML fetch (redirects re-guarded every hop) lives in ./fetch-html so
// it is unit-testable in isolation; the runners keep calling getHtml.
const getHtml = fetchHtml;

/* ── persistence (probe first, then upsert identity-first) ── */
export async function persist(opts: {
  title: string;
  artist: string;
  streamUrl: string;
  source: string;
  coverUrl?: string;
  bitrate?: number;
  sourceUrl?: string;
  sourceId?: string;
}): Promise<boolean> {
  const { title, artist, streamUrl, source } = opts;
  if (!title || title.trim().length < 2) return false;
  if (!(await probeStream(streamUrl))) return false;

  let a = await prisma.artist.findFirst({ where: { name: artist } });
  if (!a) {
    try { a = await prisma.artist.create({ data: { name: artist, slug: slugify(artist, 'artist'), avatarUrl: opts.coverUrl ?? null } }); }
    catch { a = await prisma.artist.findFirst({ where: { name: artist } }); }
  }
  if (!a) return false;

  const normalizedTitle = title.trim();
  const normalizedArtist = artist.trim();
  const baseSlug = slugify(`${normalizedArtist}-${normalizedTitle}`, source.slice(0, 4));
  const searchText = buildTrackSearchText(normalizedTitle, normalizedArtist);
  // Identity is `@@unique([title, artistName])`, not the slug: upserting by slug
  // let two spellings of the same song create two rows and made a slug collision
  // abort the whole run.
  const track = await prisma.track.upsert({
    where: { title_artistName: { title: normalizedTitle, artistName: normalizedArtist } },
    update: {
      streamUrl,
      coverUrl: opts.coverUrl ?? null,
      sourceUrl: opts.sourceUrl ?? null,
      hasMeasuredStream: true,
      searchText,
    },
    create: {
      slug: baseSlug,
      title: normalizedTitle,
      artistName: normalizedArtist,
      artistId: a.id,
      coverUrl: opts.coverUrl ?? null,
      streamUrl,
      qualityBitrate: opts.bitrate ?? 320,
      source,
      sourceId: opts.sourceId ?? `src-${source}-${baseSlug}`,
      sourceUrl: opts.sourceUrl ?? null,
      hasMeasuredStream: true,
      searchText,
    },
  }).catch(async (err: { code?: string }) => {
    if (err?.code !== 'P2002') throw err;
    // A different track already owns this slug — keep the identity unique and
    // give the newcomer a suffixed slug instead of losing it.
    const slug = `${baseSlug}-${Date.now().toString(36)}`;
    return prisma.track.upsert({
      where: { title_artistName: { title: normalizedTitle, artistName: normalizedArtist } },
      update: { streamUrl, coverUrl: opts.coverUrl ?? null, sourceUrl: opts.sourceUrl ?? null, hasMeasuredStream: true, searchText },
      create: {
        slug,
        title: normalizedTitle,
        artistName: normalizedArtist,
        artistId: a.id,
        coverUrl: opts.coverUrl ?? null,
        streamUrl,
        qualityBitrate: opts.bitrate ?? 320,
        source,
        sourceId: opts.sourceId ?? `src-${source}-${slug}`,
        sourceUrl: opts.sourceUrl ?? null,
        hasMeasuredStream: true,
        searchText,
      },
    });
  });
  // Quality ladder: remember every resolved stream so a better one can be promoted later.
  await recordVariant(track.id, streamUrl, opts.bitrate ?? 320, source).catch(() => null);
  return true;
}

/** Upsert a probe-gated quality variant for a track (docs/ROADMAP.md — quality ladder). */
export async function recordVariant(trackId: string, url: string, bitrate: number, source: string): Promise<void> {
  await prisma.trackVariant.upsert({
    where: { trackId_url: { trackId, url } },
    update: { bitrate },
    create: { trackId, url, bitrate, source, format: guessFormat(url) },
  });
}

/* ── circuit breaker (one per source key) ──────────────────────────────────
 * A source that keeps failing its ledger is stopped for a cooldown instead of
 * being hammered on every click/tick. The pure state machine lives in
 * `@jamiomusic/sourcer`; this module owns the single shared registry and the
 * wiring to real runs. Time defaults to Date.now; tests inject a registry built
 * with a fake clock so the OPEN → HALF-OPEN transition is deterministic.
 */
export const sourceBreakers = new CircuitBreakerRegistry({
  failureThreshold: 3,
  cooldownMs: 60_000,
});

/** What the real ingest hands back to the breaker. */
export interface SourceRunOutcome {
  seen: number;
  saved: number;
  ledgerId: string;
  status: string;
}

/** Honest result of a breaker-guarded run: either the real run or a refusal. */
export type SourceRunResult =
  | { seen: number; saved: number; ledgerId: string; status: string; blocked: false }
  | {
      seen: 0;
      saved: 0;
      ledgerId: '';
      status: 'CIRCUIT_OPEN';
      blocked: true;
      reason: 'circuit-open';
      retryAfterMs: number;
      message: string;
    };

/**
 * Guard `run` with the registry's breaker for `key`. A ledger `FAILED` (or a
 * thrown error) counts as a failure; `COMPLETED`/`PARTIAL` count as success and
 * close the circuit. While OPEN we return a typed zero-progress result — no
 * ledger row, no tracks, nothing fabricated — rather than calling the source.
 * Injecting `registry` + `run` keeps this unit-testable with a fake clock.
 */
export async function runSourceWithBreaker(
  registry: CircuitBreakerRegistry,
  run: (key: string, limit: number) => Promise<SourceRunOutcome>,
  key: string,
  limit = 20,
): Promise<SourceRunResult> {
  const breaker = registry.for(key);
  // tryAcquire also materialises the time-based OPEN → HALF-OPEN transition and
  // reserves the single probe slot, so concurrent callers cannot sneak through.
  if (!breaker.tryAcquire()) {
    const retryAfterMs = breaker.retryAfterMs();
    return {
      seen: 0,
      saved: 0,
      ledgerId: '',
      status: 'CIRCUIT_OPEN',
      blocked: true,
      reason: 'circuit-open',
      retryAfterMs,
      message: `منبع «${key}» موقتاً متوقف است (مدار باز) — ${Math.ceil(retryAfterMs / 1000)} ثانیه صبر کن`,
    };
  }
  try {
    const outcome = await run(key, limit);
    if (outcome.status === 'FAILED') breaker.recordFailure();
    else breaker.recordSuccess();
    return {
      seen: outcome.seen,
      saved: outcome.saved,
      ledgerId: outcome.ledgerId,
      status: outcome.status,
      blocked: false,
    };
  } catch (err) {
    breaker.recordFailure();
    throw err;
  }
}

/* ── source runners ── */
/** One in-flight run per source: a double-clicked admin button must not run twice. */
const runningSources = new Set<string>();

export async function runSource(key: string, limit = 20): Promise<SourceRunResult> {
  if (runningSources.has(key)) throw new Error(`منبع «${key}» همین حالا در حال اجراست`);
  runningSources.add(key);
  try {
    return await runSourceWithBreaker(sourceBreakers, runSourceInner, key, limit);
  } finally {
    runningSources.delete(key);
  }
}

async function runSourceInner(key: string, limit = 20): Promise<SourceRunOutcome> {
  const site = SOURCES.find((s) => s.key === key);
  if (!site) throw new Error(`unknown source: ${key}`);

  const cfg = await prisma.sourceConfig.findUnique({ where: { key } });
  if (cfg && !cfg.enabled) throw new Error(`منبع «${key}» غیرفعال است — از پنل ادمین فعالش کن`);

  const ledger = await prisma.ingestJob.create({ data: { source: key, status: 'RUNNING', message: `limit=${limit}` } });
  let seen = 0;
  let saved = 0;
  let failed = 0;
  let status = 'COMPLETED';
  let message = '';

  try {
    const listHtml = await getHtml(site.listUrl);
    if (!listHtml) throw new Error('listing page unreachable');

    if (site.strategy === 'inline') {
      // One listing page, many songs: group the page's MP3s by track identity,
      // then keep the best bitrate found for each.
      const byKey = new Map<string, string[]>();
      for (const url of extractMp3s(listHtml)) {
        const k = songKey(url);
        if (!k || k.length < 3) continue;
        const arr = byKey.get(k) || [];
        if (!arr.includes(url)) arr.push(url);
        byKey.set(k, arr);
      }
      for (const [k, urls] of byKey.entries()) {
        if (seen >= limit) break;
        seen += 1;
        const best = pickBestVariant(urls);
        if (!best) continue;
        const { artist, title } = splitArtistTitle(k);
        // One bad item (probe failure, slug collision, DB hiccup) must not abort
        // the rest of the run — count it and keep going.
        try {
          if (await persist({ title, artist, streamUrl: best.url, source: site.key, bitrate: best.bitrate, sourceUrl: site.listUrl })) saved += 1;
          else failed += 1;
        } catch (err) {
          failed += 1;
          console.warn(`[sourcer] item failed (${k}):`, (err as Error)?.message ?? err);
        }
      }
    } else {
      const postLinks = extractPostLinks(listHtml, site.postLinkFilter, site.baseUrl).slice(0, limit);
      for (const postUrl of postLinks) {
        if (seen >= limit) break;
        seen += 1;
        const html = await getHtml(postUrl);
        if (!html) continue;

        if (site.key === 'radiojavan') {
          const post = parseRadioJavanPost(html, postUrl);
          if (!post) continue;
          // RadioJavan's measured deterministic pattern — probeStream validates it.
          try {
            if (await persist({ title: post.title, artist: post.artist, streamUrl: rjStream(post.slug), source: site.key, coverUrl: post.cover, bitrate: 320, sourceUrl: postUrl, sourceId: `rj-${post.slug}` })) saved += 1;
            else failed += 1;
          } catch (err) {
            failed += 1;
            console.warn(`[sourcer] item failed (${postUrl}):`, (err as Error)?.message ?? err);
          }
          continue;
        }

        // nex1 / irmusic: one song per post page; highest-bitrate MP3 wins.
        // Parsing stays inside the per-item guard so one malformed filename
        // cannot abort the rest of the batch.
        try {
          const best = pickBestVariant(extractMp3s(html));
          if (!best) continue;
          const parsed = splitArtistTitle(safeDecode(best.url.split('/').pop()!.replace(/\.mp3$/i, '')));
          if (await persist({ title: parsed.title, artist: parsed.artist, streamUrl: best.url, source: site.key, coverUrl: ogImage(html), bitrate: best.bitrate, sourceUrl: postUrl })) saved += 1;
          else failed += 1;
        } catch (err) {
          failed += 1;
          console.warn(`[sourcer] item failed (${postUrl}):`, (err as Error)?.message ?? err);
        }
      }
    }
    message = `${saved}/${seen} ذخیره شد${failed ? ` — ${failed} خطا` : ''}`;
    // A run that saved nothing out of N is not "completed": the ledger is what the
    // panel and the webhook report, so say PARTIAL instead of claiming success.
    if (status !== 'FAILED' && seen > 0 && saved < seen) status = 'PARTIAL';
  } catch (err: any) {
    status = 'FAILED';
    message = err?.message || String(err);
  }

  // A failure to write the ledger must not lose the run: log it and keep going,
  // otherwise the row stays RUNNING forever with no watchdog to close it.
  await prisma.ingestJob
    .update({ where: { id: ledger.id }, data: { status, itemsCount: saved, message } })
    .catch((err) => console.warn('[sourcer] could not close the run ledger:', (err as Error)?.message ?? err));

  // Post-run automation, best-effort: close discovery tasks the archive can now
  // satisfy, then tell subscribers. Neither step may fail the ingest itself.
  try {
    await fulfilDownloadTasks();
  } catch (err: any) {
    console.warn('[sourcer] fulfil watcher failed:', err?.message ?? err);
  }
  void dispatchWebhooks('ingest.completed', { source: key, seen, saved, status, message, ledgerId: ledger.id });

  return { seen, saved, ledgerId: ledger.id, status };
}

export function sourceHealth() {
  return prisma.ingestJob.groupBy({
    by: ['source'],
    _max: { createdAt: true },
    _sum: { itemsCount: true },
    _count: true,
  });
}

/* ── breaker admin surface ───────────────────────────────────────────────── */

/** Snapshot of every breaker that has seen a run (key → state/failures). */
export function sourceBreakerBoard(): Record<string, CircuitSnapshot> {
  return sourceBreakers.snapshot();
}

/** Reset one breaker now, or every breaker when no key is given. */
export function resetSourceBreaker(key?: string): boolean {
  if (key === undefined) {
    sourceBreakers.reset();
    return true;
  }
  if (!sourceBreakers.get(key)) return false;
  sourceBreakers.reset(key);
  return true;
}

/** Register the breaker state/reset routes (called from server.ts). */
export async function registerSourceBreakerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/admin/sources/breakers', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { breakers: sourceBreakerBoard() };
  });

  app.post('/api/v1/admin/sources/breakers/:key/reset', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    if (!resetSourceBreaker(key)) return reply.code(404).send({ error: 'unknown source breaker' });
    return { ok: true, key };
  });
}
