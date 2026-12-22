/**
 * Import RadioJavan tracks through the app API2 — no browser/cookie needed.
 *
 * Sources: trending | popular | featured (paged), an artist's discography, or a
 * search query. Every candidate goes through the same probe-gated persist()
 * path as other crawlers, so a dead link can never enter the archive.
 *
 * Usage (inside the API container):
 *   npx tsx scripts/import-radiojavan-api.ts --mode trending --limit 20
 *   npx tsx scripts/import-radiojavan-api.ts --mode artist --query "Ebi" --limit 50
 *   npx tsx scripts/import-radiojavan-api.ts --mode search --query "ebi asal" --dry-run
 */
import { prisma } from '../src/db';
import { persist } from '../src/sourcer';
import { fetchRjApi2, isRadioJavanMediaUrl, type RjApi2Track } from '../src/lib/radiojavan';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

async function loadItems(mode: string, query: string, max: number): Promise<RjApi2Track[]> {
  if (mode === 'artist') {
    const d = await fetchRjApi2<{ mp3s?: RjApi2Track[] }>('artist', { query }, 12000);
    return (d.mp3s ?? []).slice(0, max || undefined);
  }
  if (mode === 'search') {
    const d = await fetchRjApi2<{ mp3s?: RjApi2Track[] }>('search', { query }, 12000);
    return (d.mp3s ?? []).slice(0, max || undefined);
  }
  const type = ['trending', 'popular', 'featured'].includes(mode) ? mode : 'trending';
  const out: RjApi2Track[] = [];
  const maxPages = Math.max(1, Math.ceil((max || 20) / 20));
  for (let page = 1; page <= maxPages; page += 1) {
    const list = await fetchRjApi2<RjApi2Track[]>('mp3s', { url: 'mp3s', type, page }, 10000);
    if (!Array.isArray(list) || list.length === 0) break;
    out.push(...list);
    if (max > 0 && out.length >= max) break;
  }
  return max > 0 ? out.slice(0, max) : out;
}

async function main() {
  const mode = arg('mode', 'trending') ?? 'trending';
  const query = arg('query', '') ?? '';
  const limit = Number(arg('limit', '20')) || 0;
  const dryRun = hasFlag('dry-run');
  if ((mode === 'artist' || mode === 'search') && !query.trim()) {
    console.error('--query is required for artist/search mode');
    process.exit(1);
  }
  const items = await loadItems(mode, query.trim(), limit);
  console.log(JSON.stringify({ event: 'start', mode, query, items: items.length, dryRun }));
  let saved = 0;
  let skipped = 0;
  let failed = 0;
  for (const item of items) {
    const link = item.link;
    const title = (item.song || item.title || '').replace(/^[^"]*-\s*"?|"$/g, '').trim();
    const artist = (item.artist || '').trim();
    if (!title || !artist || !isRadioJavanMediaUrl(link) || item.id === undefined) {
      skipped += 1;
      continue;
    }
    const payload = {
      title,
      artist,
      streamUrl: link,
      source: 'radiojavan',
      coverUrl: typeof item.photo === 'string' ? item.photo : undefined,
      bitrate: 256,
      sourceUrl: typeof item.share_link === 'string' ? item.share_link : undefined,
      sourceId: `rj-id-${item.id}`,
      albumTitle: typeof item.album_album === 'string' ? item.album_album : undefined,
      releaseYear: Number.isFinite(Number(item.release_year)) ? Number(item.release_year) : undefined,
      duration: Number.isFinite(Number(item.duration)) ? Number(item.duration) : undefined,
    };
    if (dryRun) {
      if (saved < 3) console.log(JSON.stringify({ event: 'sample', ...payload }));
      saved += 1;
      continue;
    }
    try {
      const ok = await persist(payload);
      if (ok) saved += 1; else skipped += 1;
    } catch (err) {
      failed += 1;
      console.log(JSON.stringify({ event: 'failed', id: item.id, error: (err as Error)?.message?.slice(0, 140) }));
    }
    if ((saved + skipped + failed) % 10 === 0) {
      console.log(JSON.stringify({ event: 'progress', saved, skipped, failed }));
    }
  }
  console.log(JSON.stringify({ event: 'done', saved, skipped, failed, total: items.length, dryRun }));
}

main().then(() => prisma.$disconnect()).catch((err) => {
  console.error(err);
  prisma.$disconnect().then(() => process.exit(1));
});
