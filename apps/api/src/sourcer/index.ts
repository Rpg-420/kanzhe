/**
 * sourcer — the pluggable source system (Phase 1 port from the platform).
 *
 * Each source implements the same shape: the ingest gate (probeStream) verifies
 * the stream before anything is stored, and every run writes an IngestJob
 * ledger row that the admin dashboard reads — measured state, never silence.
 *
 * Measured patterns (docs/SOURCE-EXTRACTION-PLAYBOOK.md):
 *   - tehranmusic: homepage ships ~38 direct MP3s  (inline)
 *   - mifamusic:   homepage + 3,661-page archive    (inline)
 *   - nex1music:   post pages with 320/128/64       (posts)
 *   - irmusic:     genre listing -> posts -> 128/full (posts)
 *   - radiojavan:  song pages + deterministic 320 URL (posts + pattern)
 */
import axios from 'axios';
import { prisma } from '../db';
import { probeStream, slugify } from '../lib';
import { buildTrackSearchText } from '../lib/search-core';
import { fulfilDownloadTasks } from '../downloads';
import { dispatchWebhooks } from '../webhooks';

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36' };
const MP3_RE = /https?:\/\/[^\s"'<>]+\.mp3/gi;

export interface SourceDef {
  key: string;
  label: string;
  baseUrl: string;
  listUrl: string;
  strategy: 'inline' | 'posts';
  postLinkFilter?: RegExp;
}

export const SOURCES: SourceDef[] = [
  { key: 'tehranmusic', label: 'تهران موزیک (mytehranmusic.com)', baseUrl: 'https://mytehranmusic.com', listUrl: 'https://mytehranmusic.com/', strategy: 'inline' },
  { key: 'mifamusic', label: 'میفا موزیک (mifa-music.ir)', baseUrl: 'https://mifa-music.ir', listUrl: 'https://mifa-music.ir/', strategy: 'inline' },
  { key: 'nex1music', label: 'نکس وان موزیک (nex1music.com)', baseUrl: 'https://nex1music.com', listUrl: 'https://nex1music.com/', strategy: 'posts', postLinkFilter: /nex1music\.com\/.+\/$/ },
  { key: 'irmusic', label: 'آی آر موزیک (ir-music.ir)', baseUrl: 'https://ir-music.ir', listUrl: 'https://ir-music.ir/download/pop-music/', strategy: 'posts', postLinkFilter: /ir-music\.ir\/\d+\// },
  {
    key: 'radiojavan',
    label: 'رادیو جوان (play.radiojavan.com)',
    baseUrl: 'https://play.radiojavan.com',
    listUrl: 'https://play.radiojavan.com/',
    strategy: 'posts',
    postLinkFilter: /play\.radiojavan\.com\/song\//,
  },
];

/** RadioJavan's measured deterministic 320 kbps URL (HTTP 206 verified). */
export const rjStream = (slug: string) => `https://host2.rjmedia-content.app/media/mp3/${slug}/mp3_320.mp3`;

/* ── helpers ── */
const getHtml = async (url: string): Promise<string | null> => {
  try {
    const res = await axios.get(url, { headers: HEADERS, timeout: 20000, responseType: 'text' });
    return typeof res.data === 'string' ? res.data : null;
  } catch (err: any) {
    console.warn(`[sourcer] GET ${url} failed:`, err?.message || err);
    return null;
  }
};

const stripQuality = (s: string) => s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
const songKey = (u: string) => stripQuality(decodeURIComponent((u.split('/').pop() || '').replace(/\.mp3$/i, ''))).toLowerCase();
const bitrateOf = (u: string): number => {
  const d = decodeURIComponent(u);
  if (/\b64\]|\(64\)|-64\./i.test(d)) return 64;
  if (/128/.test(d)) return 128;
  return 320;
};

const splitArtistTitle = (key: string): { artist: string; title: string } => {
  const cleaned = stripQuality(key);
  const d = cleaned.indexOf(' - ');
  if (d > 0) return { artist: cleaned.slice(0, d).trim(), title: cleaned.slice(d + 3).trim() };
  return { artist: 'Unknown Artist', title: cleaned };
};

const extractMp3s = (html: string): string[] => [...new Set(html.match(MP3_RE) || [])];

const extractPostLinks = (html: string, filter: RegExp | undefined, baseUrl: string): string[] => {
  const out = new Set<string>();
  const re = /href="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    let url = m[1];
    if (!url.startsWith('http')) url = `${baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
    if (!url.startsWith(baseUrl)) continue;
    if (filter && !filter.test(url)) continue;
    if (/\.(jpg|jpeg|png|webp|css|js|ico|svg|woff2?)(\?|$)/i.test(url)) continue;
    out.add(url.split('#')[0]);
  }
  return [...out];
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

const guessFormat = (url: string): string => {
  const m = url.split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  return m ? m[1].toLowerCase() : 'mp3';
};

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
        const best = [...urls].sort((x, y) => bitrateOf(y) - bitrateOf(x))[0];
        const { artist, title } = splitArtistTitle(k);
        if (await persist({ title, artist, streamUrl: best, source: site.key, bitrate: bitrateOf(best), sourceUrl: site.listUrl })) saved += 1;
      }
    } else {
      const postLinks = extractPostLinks(listHtml, site.postLinkFilter, site.baseUrl).slice(0, limit);
      for (const postUrl of postLinks) {
        if (seen >= limit) break;
        seen += 1;
        const html = await getHtml(postUrl);
        if (!html) continue;

        let slug = '';
        let title = '';
        let artist = '';
        let cover: string | undefined;
        let bitrate = 320;

        if (site.key === 'radiojavan') {
          const m = /\/song\/([a-z0-9-]+)/.exec(postUrl);
          if (!m) continue;
          slug = m[1];
          const ogTitle = /<meta property="og:title" content="([^"]+)"/.exec(html)?.[1] ?? slug;
          const by = /^(.*?)\s*(?:-\s*(?:Single|EP|Remix))?\s+by\s+(.+)$/i.exec(ogTitle);
          title = (by ? by[1] : ogTitle).trim();
          artist = by
            ? by[2].trim()
            : decodeURIComponent((/play\.radiojavan\.com\/artist\/(?!radio)([^"'&+/]+)/.exec(html)?.[1] ?? '').replace(/\+/g, ' ')).trim() || 'Unknown Artist';
          cover = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
          // RadioJavan's measured deterministic pattern — probeStream validates it.
          if (await persist({ title, artist, streamUrl: rjStream(slug), source: site.key, coverUrl: cover, bitrate: 320, sourceUrl: postUrl, sourceId: `rj-${slug}` })) saved += 1;
          continue;
        }

        // nex1 / irmusic: mp3 variants on the post page; best bitrate wins.
        const urls = extractMp3s(html);
        if (urls.length === 0) continue;
        const variants = new Map<string, { url: string; bitrate: number }>();
        for (const u of urls) {
          const k = songKey(u);
          const b = bitrateOf(u);
          const cur = variants.get(k);
          if (!cur || b > cur.bitrate) variants.set(k, { url: u, bitrate: b });
        }
        const best = [...variants.values()].sort((x, y) => y.bitrate - x.bitrate)[0];
        const parsed = splitArtistTitle(decodeURIComponent(best.url.split('/').pop()!.replace(/\.mp3$/i, '')));
        title = parsed.title;
        artist = parsed.artist;
        cover = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
        bitrate = best.bitrate;
        if (await persist({ title, artist, streamUrl: best.url, source: site.key, coverUrl: cover, bitrate, sourceUrl: postUrl })) saved += 1;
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
