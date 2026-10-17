/**
 * sourcer — the ingest runners.
 *
 * The registry and the pure parsing live in `@jamiomusic/sourcer`; this file
 * owns the side effects: the ingest gate (probeStream) verifies the stream
 * before anything is stored, and every run writes an IngestJob ledger row the
 * admin dashboard reads — measured state, never silence.
 */
import axios from 'axios';
import { prisma } from '../db';
import { probeStream, slugify } from '../lib';
import { buildTrackSearchText } from '../lib/search-core';
import { fulfilDownloadTasks } from '../downloads';
import { dispatchWebhooks } from '../webhooks';
import {
  SOURCES,
  USER_AGENT,
  rjStream,
  extractMp3s,
  extractPostLinks,
  ogImage,
  guessFormat,
  pickBestVariant,
  parseRadioJavanPost,
  songKey,
  splitArtistTitle,
  type SourceDef,
} from '@jamiomusic/sourcer';

export { SOURCES, rjStream };
export type { SourceDef };

const HEADERS = { 'User-Agent': USER_AGENT };

/* ── fetch ── */
const getHtml = async (url: string): Promise<string | null> => {
  try {
    const res = await axios.get(url, { headers: HEADERS, timeout: 20000, responseType: 'text' });
    return typeof res.data === 'string' ? res.data : null;
  } catch (err: any) {
    console.warn(`[sourcer] GET ${url} failed:`, err?.message || err);
    return null;
  }
};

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

  const trackSlug = slugify(`${artist}-${title}`, source.slice(0, 4));
  const searchText = buildTrackSearchText(title, artist);
  const track = await prisma.track.upsert({
    where: { slug: trackSlug },
    update: {
      streamUrl,
      coverUrl: opts.coverUrl ?? null,
      sourceUrl: opts.sourceUrl ?? null,
      hasMeasuredStream: true,
      searchText,
    },
    create: {
      slug: trackSlug,
      title: title.trim(),
      artistName: artist.trim(),
      artistId: a.id,
      coverUrl: opts.coverUrl ?? null,
      streamUrl,
      qualityBitrate: opts.bitrate ?? 320,
      source,
      sourceId: opts.sourceId ?? `src-${source}-${trackSlug}`,
      sourceUrl: opts.sourceUrl ?? null,
      hasMeasuredStream: true,
      searchText,
    },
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
export async function runSource(key: string, limit = 20): Promise<{ seen: number; saved: number; ledgerId: string }> {
  const site = SOURCES.find((s) => s.key === key);
  if (!site) throw new Error(`unknown source: ${key}`);

  const cfg = await prisma.sourceConfig.findUnique({ where: { key } });
  if (cfg && !cfg.enabled) throw new Error(`منبع «${key}» غیرفعال است — از پنل ادمین فعالش کن`);

  const ledger = await prisma.ingestJob.create({ data: { source: key, status: 'RUNNING', message: `limit=${limit}` } });
  let seen = 0;
  let saved = 0;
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
        if (await persist({ title, artist, streamUrl: best.url, source: site.key, bitrate: best.bitrate, sourceUrl: site.listUrl })) saved += 1;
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
          if (await persist({ title: post.title, artist: post.artist, streamUrl: rjStream(post.slug), source: site.key, coverUrl: post.cover, bitrate: 320, sourceUrl: postUrl, sourceId: `rj-${post.slug}` })) saved += 1;
          continue;
        }

        // nex1 / irmusic: one song per post page; highest-bitrate MP3 wins.
        const best = pickBestVariant(extractMp3s(html));
        if (!best) continue;
        const parsed = splitArtistTitle(decodeURIComponent(best.url.split('/').pop()!.replace(/\.mp3$/i, '')));
        if (await persist({ title: parsed.title, artist: parsed.artist, streamUrl: best.url, source: site.key, coverUrl: ogImage(html), bitrate: best.bitrate, sourceUrl: postUrl })) saved += 1;
      }
    }
    message = `${saved}/${seen} ذخیره شد`;
  } catch (err: any) {
    status = 'FAILED';
    message = err?.message || String(err);
  }

  await prisma.ingestJob.update({ where: { id: ledger.id }, data: { status, itemsCount: saved, message } });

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
