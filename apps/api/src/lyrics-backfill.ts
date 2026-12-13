/**
 * Lyrics backfill.
 *
 * Only a few percent of the catalogue had lyrics, even though LRCLIB is keyless
 * and already wired into every import path — lyric lookup ran *once*, at import
 * time, and any miss was permanent. This job walks the tracks that still have no
 * lyrics, oldest imports included, and retries. Misses are remembered for a day
 * so a nightly run does not hammer the same dozen tracks forever.
 */
import { prisma } from './db';
import { fetchSyncedLyricsFromLrclib } from './lyrics-lrclib';

export interface LyricsBackfillResult {
  scanned: number;
  filled: number;
  missed: number;
  finished: boolean;
}

/**
 * Second source: lyrics.ovh (keyless, plain text only).
 *
 * LRCLIB answers for well-known releases and misses almost everything imported
 * from Audius or via transliterated Persian names. This one is plain-text but has
 * a different index, so it fills a different slice — better a readable lyric
 * without timestamps than an empty panel. Synced lyrics from LRCLIB always win.
 */
async function fetchPlainLyricsFromOvh(artistName: string, title: string): Promise<string | null> {
  const artist = artistName.trim();
  const track = title.trim();
  if (!artist || !track) return null;
  try {
    const res = await fetch(`https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(track)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { lyrics?: string };
    const text = typeof data.lyrics === 'string' ? data.lyrics.trim() : '';
    return text.length > 20 ? text : null;
  } catch {
    return null;
  }
}

/** Per-process memo of recent misses: key → epoch ms. */
const recentMisses = new Map<string, number>();
const MISS_TTL_MS = 24 * 3600_000;

function isMissFresh(key: string): boolean {
  const at = recentMisses.get(key);
  if (!at) return false;
  if (Date.now() - at > MISS_TTL_MS) {
    recentMisses.delete(key);
    return false;
  }
  return true;
}

/**
 * @param limit how many tracks to attempt this run (each is up to 2 HTTP calls)
 * @param concurrency parallel lookups; keep it low, LRCLIB is a free service
 */
export async function backfillLyrics(opts: { limit?: number; concurrency?: number } = {}): Promise<LyricsBackfillResult> {
  const limit = Math.max(1, Math.min(Number(opts.limit) || 120, 600));
  const concurrency = Math.max(1, Math.min(Number(opts.concurrency) || 3, 6));

  const rows = await prisma.track.findMany({
    where: {
      syncedLyrics: null,
      hiddenFromPublic: false,
      // Podcast episodes carry a description, not a song lyric; asking LRCLIB
      // for them is pure noise.
      NOT: [{ sourceId: { startsWith: 'pod-' } }, { source: 'PODCAST' }],
    },
    select: { id: true, title: true, artistName: true },
    // Least recently attempted first: a row that LRCLIB will never have must not
    // occupy the head of every run (that starved the older catalogue forever).
    orderBy: [{ lyricsCheckedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }],
    take: limit * 4,
  });

  // Mark the rows this pass looked at, so the next run starts further down.
  if (rows.length > 0) {
    await prisma.track
      .updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { lyricsCheckedAt: new Date() } })
      .catch(() => undefined);
  }

  const targets = rows.filter((row) => !isMissFresh(`${row.artistName}::${row.title}`)).slice(0, limit);
  let filled = 0;
  let missed = 0;
  let cursor = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
      while (cursor < targets.length) {
        const row = targets[cursor++];
        if (!row) continue;
        const key = `${row.artistName}::${row.title}`;
        try {
          const lrc = await fetchSyncedLyricsFromLrclib(row.artistName, row.title);
          let text = lrc?.syncedLyrics ?? lrc?.plainLyrics ?? null;
          if (!text) text = await fetchPlainLyricsFromOvh(row.artistName, row.title);
          if (!text) {
            recentMisses.set(key, Date.now());
            missed += 1;
            continue;
          }
          await prisma.track.update({ where: { id: row.id }, data: { syncedLyrics: text } });
          filled += 1;
        } catch {
          missed += 1;
        }
      }
    }),
  );

  return { scanned: targets.length, filled, missed, finished: rows.length < limit * 4 };
}
