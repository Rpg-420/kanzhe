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

/* ── source runners ── */
/** One in-flight run per source: a double-clicked admin button must not run twice. */
const runningSources = new Set<string>();

export async function runSource(key: string, limit = 20): Promise<{ seen: number; saved: number; ledgerId: string }> {
  if (runningSources.has(key)) throw new Error(`منبع «${key}» همین حالا در حال اجراست`);
  runningSources.add(key);
  try {
    return await runSourceInner(key, limit);
  } finally {
    runningSources.delete(key);
  }
}

async function runSourceInner(key: string, limit = 20): Promise<{ seen: number; saved: number; ledgerId: string }> {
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

  return { seen, saved, ledgerId: ledger.id };
}

export function sourceHealth() {
  return prisma.ingestJob.groupBy({
    by: ['source'],
    _max: { createdAt: true },
    _sum: { itemsCount: true },
    _count: true,
  });
}
