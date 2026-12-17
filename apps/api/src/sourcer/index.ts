/**
 * sourcer — the ingest runners.
 *
 * The registry and the pure parsing live in `@jamiomusic/sourcer`; this file
 * owns the side effects: the ingest gate (probeStream) verifies the stream
 * before anything is stored, and every run writes an IngestJob ledger row the
 * admin dashboard reads — measured state, never silence.
 */
import { prisma } from '../db';
import { probeStreamDetails, slugify } from '../lib';
import { fetchHtml, fetchHtmlDetailed } from './fetch-html';
import { buildTrackSearchText, foldConsonants } from '../lib/search-core';
import { fulfilDownloadTasks } from '../downloads';
import { dispatchWebhooks } from '../webhooks';
import { auditFromReq } from '../audit';
import { resolveAndMirrorCover } from '../covers';
import {
  SOURCES,
  rjStream,
  extractMp3s,
  extractInlineTracks,
  extractPostLinks,
  ogImage,
  guessFormat,
  pickBestVariant,
  parseRadioJavanPost,
  decodeEntities,
  safeDecode,
  displayKey,
  songKey,
  splitArtistTitle,
  type InlineTrackHint,
  type SourceDef,
} from '@jamiomusic/sourcer';
import { CircuitBreakerRegistry, type CircuitSnapshot } from '@jamiomusic/sourcer';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requirePermission } from '../acl';

export { SOURCES, rjStream };
export type { SourceDef };

/* ── bounds ─────────────────────────────────────────────────────────────────
 * One admin click (and one scheduler tick) must not turn into an unbounded
 * crawl: the caller's limit is clamped, a listing's MP3 soup is capped before
 * grouping, each hop is polite, and the whole run has a single hard deadline.
 */
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;

/** Per-run ceiling for 'posts' sources: each item costs its own page fetch. */
export const POSTS_STRATEGY_MAX = 20;
export const MAX_PAGE_MP3S = 500;
export const MAX_PAGE_GROUPS = 200;
/** Mutable so unit tests can set delays to zero without weakening production defaults. */
export const crawlerTuning = {
  fetchDelayMs: 250,
  crawlDeadlineMs: 90_000,
  ledgerRetries: 3,
  staleRunMs: 15 * 60_000,
};

/** Clamp any caller-supplied limit into 1..50 (non-finite → the default). */
export function clampLimit(limit: unknown, fallback = DEFAULT_LIMIT): number {
  const n = typeof limit === 'number' ? limit : Number(limit);
  if (!Number.isFinite(n)) return Math.min(MAX_LIMIT, Math.max(1, Math.floor(fallback)));
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(n)));
}

/** Derive a media filename from a URL, dropping ?query and #fragment via URL.pathname. */
export function mediaFilename(url: string): string {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = url.split(/[?#]/, 1)[0] ?? '';
  }
  return pathname.split('/').pop() ?? '';
}

/**
 * Display-case artist/title fallback from a media URL.
 *
 * `songKey` lowercases the filename for identity/dedupe; using it for the
 * stored title/artist saved all-lowercase metadata ("artist - song"). Re-derive
 * the fallback from the original URL with `displayKey` so case is preserved.
 */
export function mediaArtistTitle(url: string): { artist: string; title: string } {
  return splitArtistTitle(displayKey(url));
}

/** Collision suffix kept pure so the P2002 fallback is testable. */
export function fallbackSlug(baseSlug: string, at = Date.now()): string {
  return `${baseSlug}-${at.toString(36)}`;
}

export type IngestEvent = 'ingest.completed' | 'ingest.partial' | 'ingest.failed';

/** The ledger is the truth: a partly-saved or failed run must not announce success. */
export function ingestEventForStatus(status: string): IngestEvent {
  if (status === 'FAILED') return 'ingest.failed';
  if (status === 'PARTIAL') return 'ingest.partial';
  return 'ingest.completed';
}

/** Pure status classification shared by the runner and its tests. */
export function runStatus(seen: number, saved: number, failed: number, timedOut = false, prior = 'COMPLETED'): string {
  if (prior === 'FAILED') return 'FAILED';
  if (timedOut && saved === 0) return 'FAILED';
  // A crawl that saw nothing changed nothing: reporting COMPLETED for it is a
  // false success (a broken selector then looks like an empty catalogue) and it
  // also kept a dead source out of the breaker.
  if (seen === 0) return failed > 0 ? 'FAILED' : 'PARTIAL';
  if (saved < seen || failed > 0 || timedOut) return 'PARTIAL';
  return 'COMPLETED';
}

/* ── fetch ── */
// SSRF-safe HTML fetch (redirects re-guarded every hop) lives in ./fetch-html so
// it is unit-testable in isolation; the runners keep calling getHtml.
const getHtml = fetchHtml;

/* ── persistence (probe first, then upsert identity-first) ── */
/** Optional seams for tests: a fake probe gate and/or a fake Prisma-shaped store. */
export interface PersistDeps {
  probe?: (url: string) => Promise<boolean>;
  db?: typeof prisma;
}

export async function persist(opts: {
  title: string;
  artist: string;
  streamUrl: string;
  source: string;
  coverUrl?: string;
  bitrate?: number;
  sourceUrl?: string;
  sourceId?: string;
  albumTitle?: string;
  genre?: string;
  releaseYear?: number;
  duration?: number;
}, deps: PersistDeps = {}): Promise<boolean> {
  const { title, artist, streamUrl, source } = opts;
  if (!title || title.trim().length < 2) return false;
  // The probe gate runs before ANY write: an unplayable URL must never enter the
  // archive, and it is the first thing to skip when the stream cannot be measured.
  let probedBytes: number | null = null;
  if (deps.probe) {
    if (!(await deps.probe(streamUrl))) return false;
  } else {
    const probe = await probeStreamDetails(streamUrl);
    if (!probe.ok) return false;
    probedBytes = probe.totalBytes;
  }

  // A crawler usually has no length for a track. Its files are constant-bitrate
  // MP3s, so size/bitrate is the exact duration — without it every crawled track
  // shows no progress bar and no total time.
  let duration = opts.duration && opts.duration > 0 ? Math.round(opts.duration) : 0;
  if (!duration && probedBytes && opts.bitrate && opts.bitrate > 0) {
    duration = Math.round(probedBytes / ((opts.bitrate * 1000) / 8));
  }

  // Defensive: a source that forgets to decode leaves "&amp;" in the catalogue,
  // where it poisons artist lookups and every URL built from the name.
  // Also strip trailing bitrate suffixes ("- 128", "(320)") and normalize NBSP
  // so crawlers don't create duplicate rows for the same song.
  const normalizedTitle = decodeEntities(title)
    .replace(/\u00A0/g, ' ')
    .replace(/\s*[-–—([]\s*(?:128|192|256|320)\s*(?:kbps)?\s*[)\]]?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const normalizedArtist = decodeEntities(artist).replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();

  const db = deps.db ?? prisma;
  // Case-insensitive: the artist directory import title-cases a slug ("Mehdi
  // Darabi") while the song page spells it its own way ("Mehdi darabi"), and
  // `findFirst({ name })` on the unique index is byte-exact — every such track
  // created a second artist row and the first one stayed empty forever.
  let a = await db.artist.findFirst({ where: { name: { equals: normalizedArtist, mode: 'insensitive' } } });
  if (!a) {
    const baseSlug = slugify(normalizedArtist, 'artist');
    try {
      a = await db.artist.create({ data: { name: normalizedArtist, slug: baseSlug, avatarUrl: opts.coverUrl ?? null } });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
      // Two different display names can slugify to the same slug. Only reuse
      // the owner when the names match; otherwise append a short suffix so
      // unrelated artists are never merged by slug collision.
      const owner = await db.artist.findFirst({ where: { slug: baseSlug } });
      if (owner && owner.name.toLowerCase() === normalizedArtist.toLowerCase()) a = owner;
      else {
        for (let attempt = 2; attempt <= 10 && !a; attempt += 1) {
          try {
            a = await db.artist.create({
              data: { name: normalizedArtist, slug: `${baseSlug}-${attempt}`, avatarUrl: opts.coverUrl ?? null },
            });
          } catch (retryErr) {
            if ((retryErr as { code?: string }).code !== 'P2002') throw retryErr;
          }
        }
      }
    }
  }
  if (!a) return false;

  const resolvedCover = !deps.db
    ? (await resolveAndMirrorCover(opts.coverUrl, normalizedArtist, normalizedTitle, 6000).catch(() => null)) ?? opts.coverUrl ?? null
    : (opts.coverUrl ?? null);
  if (resolvedCover && !a.avatarUrl && !deps.db) {
    void db.artist.update({ where: { id: a.id }, data: { avatarUrl: resolvedCover } }).catch(() => undefined);
  }
  const baseSlug = slugify(`${normalizedArtist}-${normalizedTitle}`, source.slice(0, 4));
  const searchText = buildTrackSearchText(normalizedTitle, normalizedArtist);
  const searchFold = foldConsonants(`${normalizedTitle} ${normalizedArtist}`);
  // Identity is `@@unique([title, artistName])`, not the slug: upserting by slug
  // let two spellings of the same song create two rows and made a slug collision
  // abort the whole run.
  // The fields an existing row must inherit when we re-encounter the same item.
  const refresh = {
    streamUrl,
    ...(resolvedCover ? { coverUrl: resolvedCover } : {}),
    sourceUrl: opts.sourceUrl ?? null,
    hasMeasuredStream: true,
    searchText,
    searchFold,
    ...(duration > 0 ? { duration } : {}),
  };
  const existingCi = typeof (db.track as { findFirst?: unknown }).findFirst === 'function'
    ? await db.track.findFirst({
      where: {
        title: { equals: normalizedTitle, mode: 'insensitive' },
        artistName: { equals: normalizedArtist, mode: 'insensitive' },
      },
      select: { title: true, artistName: true },
    })
    : null;
  const identity = {
    title_artistName: {
      title: existingCi?.title ?? normalizedTitle,
      artistName: existingCi?.artistName ?? normalizedArtist,
    },
  };

  /**
   * A P2002 is not always the slug. Re-importing the same upstream item (same
   * `sourceId`) after a spelling change collides on `sourceId`, and the previous
   * slug retry then collided on it a second time — two failures for one track
   * that was already stored. Adopting the row that owns the id is the honest fix.
   */
  const adoptOwned = async () => {
    if (!opts.sourceId) return null;
    const owned = await db.track.findUnique({ where: { sourceId: opts.sourceId }, select: { id: true } });
    return owned ? db.track.update({ where: { id: owned.id }, data: refresh }) : null;
  };

  const track = await db.track.upsert({
    where: identity,
    update: {
      ...refresh,
      ...(opts.albumTitle ? { albumTitle: opts.albumTitle } : {}),
      ...(opts.genre ? { genre: opts.genre } : {}),
      ...(opts.releaseYear ? { releaseYear: opts.releaseYear } : {}),
    },
    create: {
      slug: baseSlug,
      title: normalizedTitle,
      artistName: normalizedArtist,
      artistId: a.id,
      albumTitle: opts.albumTitle ?? null,
      genre: opts.genre ?? null,
      releaseYear: opts.releaseYear ?? null,
      duration,
      coverUrl: resolvedCover,
      streamUrl,
      qualityBitrate: opts.bitrate ?? 320,
      source,
      sourceId: opts.sourceId ?? `src-${source}-${baseSlug}`,
      sourceUrl: opts.sourceUrl ?? null,
      hasMeasuredStream: true,
      searchText,
      searchFold,
    },
  }).catch(async (err: { code?: string }) => {
    if (err?.code !== 'P2002') throw err;
    const adopted = await adoptOwned();
    if (adopted) return adopted;
    // A different track already owns this slug — keep the identity unique and
    // give the newcomer a suffixed slug instead of losing it.
    const slug = fallbackSlug(baseSlug);
    return db.track.upsert({
      where: identity,
      update: refresh,
      create: {
        slug,
        title: normalizedTitle,
        artistName: normalizedArtist,
        artistId: a.id,
        coverUrl: resolvedCover,
        streamUrl,
        qualityBitrate: opts.bitrate ?? 320,
        source,
        sourceId: opts.sourceId ?? `src-${source}-${slug}`,
        sourceUrl: opts.sourceUrl ?? null,
        hasMeasuredStream: true,
        searchText,
        searchFold,
      },
    }).catch(async (retryErr: { code?: string }) => {
      if (retryErr?.code !== 'P2002') throw retryErr;
      // Both attempts lost: the row exists under one of the three indexes. Update
      // whichever one it is rather than reporting a track we already have as a
      // failure.
      const again = await adoptOwned();
      if (again) return again;
      const existing = await db.track.findUnique({ where: identity, select: { id: true } });
      if (existing) return db.track.update({ where: { id: existing.id }, data: refresh });
      throw retryErr;
    });
  });
  // Quality ladder: remember every resolved stream so a better one can be promoted later.
  await recordVariant(track.id, streamUrl, opts.bitrate ?? 320, source, db).catch(() => null);
  return true;
}

/** Upsert a probe-gated quality variant for a track (docs/ROADMAP.md — quality ladder). */
export async function recordVariant(trackId: string, url: string, bitrate: number, source: string, db: typeof prisma = prisma): Promise<void> {
  await db.trackVariant.upsert({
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

/** Honest result of a breaker-guarded run: either the real run or a typed refusal. */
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
    }
  | {
      seen: 0;
      saved: 0;
      ledgerId: '';
      status: 'ALREADY_RUNNING';
      blocked: true;
      reason: 'already-running';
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
  limit = DEFAULT_LIMIT,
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

/** Map a run result to its HTTP status: a double-clicked run is a conflict, not a 500. */
export function sourceRunHttpStatus(result: SourceRunResult): number {
  return result.blocked ? 409 : 200;
}

/* ── source runners ── */
/** One in-flight run per source: a double-clicked admin button must not run twice. */
const runningSources = new Set<string>();

export async function runSource(key: string, limit = DEFAULT_LIMIT, deps?: CrawlDeps): Promise<SourceRunResult> {
  const alreadyRunning = (message: string): SourceRunResult => ({
    seen: 0,
    saved: 0,
    ledgerId: '',
    status: 'ALREADY_RUNNING',
    blocked: true,
    reason: 'already-running',
    message,
  });
  if (runningSources.has(key)) {
    // Typed, not thrown: the admin route can answer 409 instead of masking a
    // benign double-click as an internal error (see sourceRunHttpStatus).
    return alreadyRunning(`منبع «${key}» همین حالا در حال اجراست`);
  }
  // Claim the in-process slot synchronously before any `await` so concurrent
  // triggers in this replica cannot race past `runningSources.has(key)`.
  runningSources.add(key);
  try {
    try {
      const db = deps?.db ?? prisma;
      const active = await db.ingestJob.count({
        where: {
          source: key,
          status: 'RUNNING',
          updatedAt: { gte: new Date(Date.now() - crawlerTuning.staleRunMs) },
        },
      });
      if (active > 0) return alreadyRunning(`منبع «${key}» در نسخه دیگری در حال اجراست`);
    } catch {
      // A ledger outage must not stop a legitimate run; the local guard still holds.
    }
    return await runSourceWithBreaker(sourceBreakers, (k, l) => runSourceInner(k, l, deps), key, clampLimit(limit));
  } finally {
    runningSources.delete(key);
  }
}

/** Injectable seams so the crawl can be exercised without network, DB or real sleeps. */
export interface CrawlDeps {
  getHtml?: (url: string) => Promise<string | null>;
  /**
   * Archive walk: 'inline' sources paginate from page 2 up to 5 by default, so a
   * run only ever sees the newest posts and an old archive can never be imported.
   * A backfill passes a deeper range (e.g. startPage 6, maxPages 10).
   */
  startPage?: number;
  maxPages?: number;
  probe?: (url: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  db?: typeof prisma;
  dispatch?: (event: IngestEvent, data: Record<string, unknown>) => Promise<void>;
  fulfil?: () => Promise<void>;
}

/**
 * Close a ledger row, retrying a few times. A still-failing update leaves the
 * row RUNNING; the next run's stale-row watchdog (`reapStaleRuns`) is the backstop.
 */
async function closeLedger(
  db: typeof prisma,
  id: string,
  data: { status: string; itemsCount: number; message: string },
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  for (let attempt = 1; attempt <= crawlerTuning.ledgerRetries; attempt += 1) {
    try {
      await db.ingestJob.update({ where: { id }, data });
      return true;
    } catch (err) {
      console.warn(`[sourcer] ledger close attempt ${attempt}/${crawlerTuning.ledgerRetries} failed:`, (err as { message?: string })?.message ?? err);
      if (attempt < crawlerTuning.ledgerRetries) await sleep(100 * attempt);
    }
  }
  return false;
}

/** Watchdog: mark orphaned RUNNING rows FAILED so a crashed run never looks alive. */
export async function reapStaleRuns(db: typeof prisma = prisma, now: () => number = Date.now): Promise<number> {
  const cutoff = new Date(now() - crawlerTuning.staleRunMs);
  try {
    const res = await db.ingestJob.updateMany({
      // updatedAt, not createdAt: a long run heartbeats it, a crashed one stops.
      where: { status: 'RUNNING', updatedAt: { lt: cutoff } },
      data: { status: 'FAILED', message: 'اجرای ناتمام توسط نگهبان ردیف‌های راکد بسته شد' },
    });
    return res.count;
  } catch (err) {
    console.warn('[sourcer] stale-ledger watchdog failed:', (err as { message?: string })?.message ?? err);
    return 0;
  }
}

export async function runSourceInner(key: string, limit = DEFAULT_LIMIT, deps: CrawlDeps = {}): Promise<SourceRunOutcome> {
  const boundedLimit = clampLimit(limit);
  const db = deps.db ?? prisma;
  const page = deps.getHtml ?? getHtml;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const persistOne = (opts: Parameters<typeof persist>[0]) => persist(opts, { probe: deps.probe, db: deps.db });
  const dispatch = deps.dispatch ?? ((event: IngestEvent, data: Record<string, unknown>) =>
    dispatchWebhooks(event as unknown as Parameters<typeof dispatchWebhooks>[0], data));

  const site = SOURCES.find((s) => s.key === key);
  if (!site) throw new Error(`unknown source: ${key}`);

  // A 'posts' source fetches each item's own page, so a big limit means dozens of
  // sequential requests and the run dies on its deadline (nex1music and irmusic
  // did exactly that and reported seen=0). Cap by strategy so the crawl finishes
  // and the next tick continues from the top of the list.
  const effectiveLimit = site.strategy === 'posts' ? Math.min(boundedLimit, POSTS_STRATEGY_MAX) : boundedLimit;

  const cfg = await db.sourceConfig.findUnique({ where: { key } });
  if (cfg && !cfg.enabled) throw new Error(`منبع «${key}» غیرفعال است — از پنل ادمین فعالش کن`);

  // Before opening a new row, close any row a crashed process left RUNNING.
  await reapStaleRuns(db, now);

  const ledger = await db.ingestJob.create({ data: { source: key, status: 'RUNNING', message: `limit=${effectiveLimit}` } });
  // A long crawl outlives the stale-row window (slow host, many probes), and the
  // watchdog would then declare a live run crashed and free its slot. Touch the
  // row while the run is alive; updatedAt moves with it (Prisma @updatedAt).
  const heartbeat = setInterval(() => {
    void db.ingestJob
      .update({ where: { id: ledger.id }, data: { itemsCount: saved } })
      .catch(() => undefined);
  }, 60_000);
  (heartbeat as { unref?: () => void }).unref?.();
  let seen = 0;
  let saved = 0;
  let failed = 0;
  let timedOut = false;
  let status = 'COMPLETED';
  let message = '';
  const deadlineAt = now() + crawlerTuning.crawlDeadlineMs;
  const expired = () => now() >= deadlineAt;

  try {
    const fetchListing = async (url: string, timeoutMs?: number): Promise<{ html: string | null; reason?: string }> => {
      if (deps.getHtml) {
        const html = await deps.getHtml(url);
        return html ? { html } : { html: null, reason: 'listing page unreachable' };
      }
      return fetchHtmlDetailed(url, undefined, timeoutMs);
    };

    const candidateListUrls = [site.listUrl, ...(site.fallbackListUrls ?? [])];
    let listHtml: string | null = null;
    let activeListUrl = site.listUrl;
    let lastReason = 'listing page unreachable';
    for (let i = 0; i < candidateListUrls.length; i += 1) {
      const candidateUrl = candidateListUrls[i]!;
      const hasMoreFallbacks = i < candidateListUrls.length - 1;
      // Fail fast on primary URLs when a fast RSS/feed fallback exists; give single-URL slow sites 30s.
      const timeoutMs = hasMoreFallbacks ? 10_000 : 30_000;
      const res = await fetchListing(candidateUrl, timeoutMs);
      if (res.html) {
        listHtml = res.html;
        activeListUrl = candidateUrl;
        break;
      }
      if (res.reason) lastReason = res.reason;
    }
    if (!listHtml) throw new Error(lastReason);

    const collectInlineGroup = (html: string, byKey: Map<string, InlineTrackHint[]>) => {
      for (const hint of extractInlineTracks(html).slice(0, MAX_PAGE_MP3S)) {
        const k = songKey(hint.url);
        if (!k || k.length < 3) continue;
        if (!byKey.has(k) && byKey.size >= MAX_PAGE_GROUPS) break;
        const arr = byKey.get(k) || [];
        if (!arr.some((item) => item.url === hint.url)) arr.push(hint);
        byKey.set(k, arr);
      }
    };

    const inlineByKey = new Map<string, InlineTrackHint[]>();
    const isFeedFallback = activeListUrl !== site.listUrl && /\/feed\/?$/i.test(activeListUrl);
    if (site.strategy === 'inline' || isFeedFallback) {
      collectInlineGroup(listHtml, inlineByKey);
      // Paginate (`/page/2/`, `/page/3/`, ...) when requested limit needs more tracks.
      if (site.strategy === 'inline' && site.paginate && inlineByKey.size < effectiveLimit && !expired()) {
        const base = activeListUrl.replace(/\/+$/, '');
        const firstPage = Math.max(2, deps.startPage ?? 2);
        const lastPage = Math.max(firstPage, Math.min(50, deps.maxPages ?? 5));
        for (let pageNum = firstPage; pageNum <= lastPage && inlineByKey.size < effectiveLimit && !expired(); pageNum += 1) {
          if (crawlerTuning.fetchDelayMs > 0) await sleep(crawlerTuning.fetchDelayMs);
          const nextHtml = await page(`${base}/page/${pageNum}/`);
          if (!nextHtml) break;
          const before = inlineByKey.size;
          collectInlineGroup(nextHtml, inlineByKey);
          if (inlineByKey.size === before) break;
        }
      }
    }

    // If an inline source fell back to an RSS feed without inline MP3s (e.g. mifamusic/feed),
    // treat the feed's `<link>` entries as post pages.
    const usePostCrawl = site.strategy === 'posts'
      ? inlineByKey.size === 0
      : (inlineByKey.size === 0 && isFeedFallback);

    if (!usePostCrawl) {
      // Each item costs a duration probe (up to 15s against a slow host), so a
      // 32-track listing crawled serially took ten minutes and tripped the
      // stale-run watchdog, which then refused the next legitimate run. Same
      // bounded pool the post crawl uses.
      const inlineEntries = [...inlineByKey.entries()].slice(0, Math.max(0, effectiveLimit));
      const inlineConcurrency = Math.max(1, Math.min(4, inlineEntries.length));
      let inlineCursor = 0;
      const processInline = async ([k, hints]: [string, InlineTrackHint[]]) => {
        if (seen >= effectiveLimit || expired()) { timedOut = expired(); if (timedOut) failed += 1; return; }
        seen += 1;
        const best = pickBestVariant(hints.map((h) => h.url));
        if (!best) { failed += 1; return; }
        const matchedHint = hints.find((h) => h.url === best.url) ?? hints[0];
        const coverUrl = matchedHint?.coverUrl ?? hints.find((h) => h.coverUrl)?.coverUrl;
        const fallback = mediaArtistTitle(matchedHint?.url ?? best.url);
        const artist = matchedHint?.artist || hints.find((h) => h.artist)?.artist || fallback.artist;
        const title = matchedHint?.title || hints.find((h) => h.title)?.title || fallback.title;
        // One bad item (probe failure, slug collision, DB hiccup) must not abort
        // the rest of the run — count it and keep going.
        try {
          if (await persistOne({ title, artist, streamUrl: best.url, source: site.key, coverUrl, bitrate: best.bitrate, sourceUrl: activeListUrl })) saved += 1;
          else failed += 1;
        } catch (err) {
          failed += 1;
          console.warn(`[sourcer] item failed (${k}):`, (err as { message?: string })?.message ?? err);
        }
      };
      await Promise.all(
        Array.from({ length: inlineConcurrency }, async () => {
          while (inlineCursor < inlineEntries.length && !expired()) {
            const next = inlineEntries[inlineCursor];
            inlineCursor += 1;
            if (next) await processInline(next);
          }
        }),
      );
    } else {
      const feedFilter =
        site.postLinkFilter ??
        new RegExp(`^${site.baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(?!feed/?$)[^/]+/?$`, 'i');
      const postLinks = extractPostLinks(listHtml, feedFilter, site.baseUrl).slice(0, effectiveLimit);
      const concurrency = crawlerTuning.fetchDelayMs > 0 ? 4 : 1;
      let cursor = 0;

      const processPost = async (postUrl: string) => {
        if (expired()) { timedOut = true; failed += 1; return; }
        const html = await page(postUrl);
        if (!html) { failed += 1; return; }

        if (site.key === 'radiojavan') {
          const post = parseRadioJavanPost(html, postUrl);
          if (!post) { failed += 1; return; }
          try {
            if (await persistOne({
              title: post.title,
              artist: post.artist,
              streamUrl: rjStream(post.slug),
              source: site.key,
              coverUrl: post.cover,
              bitrate: 320,
              sourceUrl: postUrl,
              sourceId: `rj-${post.slug}`,
              albumTitle: post.albumTitle,
            })) saved += 1;
            else failed += 1;
          } catch (err) {
            failed += 1;
            console.warn(`[sourcer] item failed (${postUrl}):`, (err as { message?: string })?.message ?? err);
          }
          return;
        }

        // nex1 / irmusic / mifa: one song per post page; highest-bitrate MP3 wins.
        try {
          const best = pickBestVariant(extractMp3s(html));
          if (!best) { failed += 1; return; }
          const parsed = splitArtistTitle(safeDecode(mediaFilename(best.url).replace(/\.mp3$/i, '')));
          if (await persistOne({ title: parsed.title, artist: parsed.artist, streamUrl: best.url, source: site.key, coverUrl: ogImage(html), bitrate: best.bitrate, sourceUrl: postUrl })) saved += 1;
          else failed += 1;
        } catch (err) {
          failed += 1;
          console.warn(`[sourcer] item failed (${postUrl}):`, (err as { message?: string })?.message ?? err);
        }
      };

      const workers = Array.from({ length: Math.min(concurrency, Math.max(1, postLinks.length)) }, async () => {
        while (cursor < postLinks.length && !expired()) {
          const idx = cursor;
          cursor += 1;
          const postUrl = postLinks[idx]!;
          seen += 1;
          if (crawlerTuning.fetchDelayMs > 0 && idx > 0) await sleep(crawlerTuning.fetchDelayMs);
          await processPost(postUrl);
        }
      });
      await Promise.all(workers);
    }
    message = `${saved}/${seen} ذخیره شد${failed ? ` — ${failed} خطا` : ''}${timedOut ? ' — مهلت جستجو به پایان رسید' : ''}`;
    // A run that saved nothing out of N (or lost items to skips/deadline) is not
    // "completed": the ledger is what the panel and webhook report.
    status = runStatus(seen, saved, failed, timedOut);
  } catch (err: unknown) {
    status = 'FAILED';
    message = (err as { message?: string })?.message || String(err);
  }

  // Retry the final write; if every attempt fails the row is left RUNNING and
  // the next run's stale-ledger watchdog closes it. Never lose the run's result.
  const closed = await closeLedger(db, ledger.id, { status, itemsCount: saved, message }, sleep);
  clearInterval(heartbeat);
  if (!closed) console.warn(`[sourcer] run ${ledger.id} left RUNNING; the stale-row watchdog will close it`);

  // Post-run automation, best-effort: close discovery tasks the archive can now
  // satisfy, then tell subscribers. Neither step may fail the ingest itself.
  try {
    await (deps.fulfil ?? fulfilDownloadTasks)();
  } catch (err: unknown) {
    console.warn('[sourcer] fulfil watcher failed:', (err as { message?: string })?.message ?? err);
  }
  const event = ingestEventForStatus(status);
  void dispatch(event, { source: key, seen, saved, failed, status, message, ledgerId: ledger.id })
    .catch((err) => console.warn('[sourcer] webhook dispatch failed:', (err as { message?: string })?.message ?? err));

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

/** Inject the ACL/audit seams so the permission surface is testable without a DB. */
export interface BreakerRouteDeps {
  permit?: (req: FastifyRequest, module: 'sources', action: 'read' | 'write') => Promise<unknown>;
  audit?: (
    req: FastifyRequest,
    action: string,
    target?: { type?: string; id?: string },
    before?: unknown,
    after?: unknown,
  ) => Promise<void>;
}

/** Register the breaker state/reset routes (called from server.ts). */
export async function registerSourceBreakerRoutes(app: FastifyInstance, deps: BreakerRouteDeps = {}): Promise<void> {
  const permit = deps.permit ?? ((req, module, action) => requirePermission(req, module, action));
  const audit = deps.audit ?? ((req, action, target, before, after) => auditFromReq(req, action, target, before, after));

  app.get('/api/v1/admin/sources/breakers', async (req, reply) => {
    if (!(await permit(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { breakers: sourceBreakerBoard() };
  });

  app.post('/api/v1/admin/sources/breakers/:key/reset', async (req, reply) => {
    if (!(await permit(req, 'sources', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    const before = sourceBreakerBoard()[key] ?? null;
    if (!resetSourceBreaker(key)) return reply.code(404).send({ error: 'unknown source breaker' });
    const after = sourceBreakerBoard()[key] ?? null;
    await audit(req, 'source.breaker.reset', { type: 'source', id: key }, before, after)
      .catch((err) => console.warn('[sourcer] breaker reset audit failed:', (err as { message?: string })?.message ?? err));
    return { ok: true, key };
  });
}
