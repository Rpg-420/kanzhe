/**
 * Radio mode — "play more like this" over the archive we actually hold.
 *
 * There is no external recommender here: similarity is what the row itself can
 * prove — the same artist, the same source plugin, or an overlap on the folded
 * consonant skeleton (which is what makes `تانتی` and `tantei` one song). The
 * candidate set is always fetched with a bounded `take`; the shuffle happens in
 * JS over that bounded page, never over the whole table.
 */
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import { publicTrack, publicTracks, TRACK_PUBLIC_SELECT } from './lib';

export const RADIO_DEFAULT_LIMIT = 20;
export const RADIO_MAX_LIMIT = 50;
/** How many rows we pull before shuffling — enough to feel random, still bounded. */
export const RADIO_CANDIDATE_CAP = 300;
/** Skeleton tokens used for the SQL arm; more than this scans too much. */
const SQL_TOKEN_ARMS = 3;

export interface RadioSeed {
  id: string;
  artistId: string | null;
  artistName?: string | null;
  genre?: string | null;
  source: string;
  searchText: string | null;
}

export type RadioCandidate = RadioSeed;

/**
 * The skeleton arm of `searchText` (`folded ｜ persian ｜ skeleton`) turned into
 * fixed-width tokens. Trigram windows are the smallest unit that still separates
 * `tnt` (Tantei) from unrelated short skeletons, and they are cheap to index
 * with the existing `gin_trgm_ops` index.
 */
export function skeletonTokens(searchText: string | null | undefined): string[] {
  const text = String(searchText ?? '');
  if (!text) return [];
  const arm = text.includes('｜') ? text.slice(text.lastIndexOf('｜') + 1) : text;
  const letters = arm.replace(/[^a-z]/g, '');
  const tokens = new Set<string>();
  for (let i = 0; i + 3 <= letters.length; i += 1) tokens.add(letters.slice(i, i + 3));
  return [...tokens];
}

/** Case/space-insensitive artist key — most imported rows have no `artistId`. */
export function artistKey(name: string | null | undefined): string {
  return String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Trimmed, case-folded genre; empty means "untagged", never a shared genre. */
function genreKey(genre: string | null | undefined): string {
  return String(genre ?? '').trim().toLowerCase();
}

/**
 * Relevance: artist > shared skeleton > same source. Zero means "not similar".
 *
 * `source` alone is NOT a similarity signal: every local import shares
 * `source = LOCAL`, so a source-only match would fill the radio with unrelated
 * tracks. It only breaks ties between rows that already matched on artist or
 * text. `artistName` matters as much as `artistId` — the archive only links an
 * `Artist` row when a source provides one, so the id is null for most imports.
 */
function scoreOf(seed: RadioSeed, candidate: RadioCandidate): number {
  let strong = 0;
  const seedArtist = artistKey(seed.artistName);
  if (seed.artistId && candidate.artistId === seed.artistId) strong += 4;
  else if (seedArtist && artistKey(candidate.artistName) === seedArtist) strong += 4;
  if (seed.searchText && seed.searchText === candidate.searchText) {
    // An identical corpus (same title+artist after folding) is the strongest
    // text signal there is, so it outranks a partial token overlap.
    strong += 3;
  } else if (seed.searchText && candidate.searchText) {
    const mine = skeletonTokens(seed.searchText);
    if (mine.length > 0) {
      const theirs = new Set(skeletonTokens(candidate.searchText));
      let overlap = 0;
      for (const token of mine) if (theirs.has(token)) overlap += 1;
      strong += Math.min(overlap, 3);
    }
  }
  // Same genre is a weak but real signal: only ~3% of the archive carries one,
  // so a shared tag (e.g. «Hip-Hop/Rap») separates related rows from noise.
  // An untagged seed or candidate never matches — two empty genres are not alike.
  const seedGenre = genreKey(seed.genre);
  if (seedGenre && genreKey(candidate.genre) === seedGenre) strong += 1;
  if (strong === 0) return 0;
  return seed.source && candidate.source === seed.source ? strong + 1 : strong;
}

/** Fisher–Yates over a copy, driven by the injected `rng` so tests are deterministic. */
function shuffled<T>(rows: T[], rng: () => number): T[] {
  const out = [...rows];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1)) % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Pure selection: drop the seed and duplicates, keep only rows with at least one
 * similarity signal, then shuffle *within* each relevance tier so the queue
 * feels random without putting an unrelated same-source track first.
 */
export function pickRadioCandidates<T extends RadioCandidate>(
  seed: RadioSeed,
  candidates: T[],
  limit: number,
  rng: () => number = Math.random,
): T[] {
  const cap = Math.min(Math.max(Math.trunc(limit) || RADIO_DEFAULT_LIMIT, 1), RADIO_MAX_LIMIT);
  const tiers = new Map<number, T[]>();
  const seen = new Set<string>([seed.id]);
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    const score = scoreOf(seed, candidate);
    if (score <= 0) continue;
    seen.add(candidate.id);
    const tier = tiers.get(score) ?? [];
    tier.push(candidate);
    tiers.set(score, tier);
  }
  const ordered = [...tiers.keys()]
    .sort((a, b) => b - a)
    .flatMap((score) => shuffled(tiers.get(score)!, rng));
  return ordered.slice(0, cap);
}

export async function registerRadioRoutes(app: FastifyInstance) {
  /**
   * Public, same limiter tier as the other read routes. Never returns the whole
   * table: `take` bounds the read, and the payload goes through `publicTrack` so
   * `sourceUrl`/`searchText`/`syncedLyrics` cannot leak.
   */
  app.get('/api/v1/tracks/:id/radio', {
    schema: {
      querystring: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: RADIO_MAX_LIMIT } },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { limit } = (req.query ?? {}) as { limit?: string | number };
    const take = Math.min(Math.max(Number(limit) || RADIO_DEFAULT_LIMIT, 1), RADIO_MAX_LIMIT);

    const seed = await prisma.track.findUnique({
      where: { id },
      select: { ...TRACK_PUBLIC_SELECT, searchText: true },
    });
    if (!seed || seed.hiddenFromPublic) return reply.code(404).send({ error: 'not found' });

    const arms: Prisma.TrackWhereInput[] = [];
    if (seed.artistId) arms.push({ artistId: seed.artistId });
    // Same artist by name: the id is null on most imported rows, so without this
    // arm "more from this artist" silently degrades to "random recent tracks".
    // Stored names keep their original casing/spacing, so fold the seed exactly
    // as the JS scorer does and ask the DB for a case-insensitive substring:
    // a case-sensitive equality arm misses `casefold artist` for `Casefold Artist`.
    if (seed.artistName) {
      const folded = artistKey(seed.artistName);
      if (folded) arms.push({ artistName: { contains: folded, mode: 'insensitive' } });
    }
    if (seed.source) arms.push({ source: seed.source });
    // Same genre arm: untagged rows contribute nothing here, so only a real
    // shared tag (mainly AUDIUS imports) widens the candidate set.
    if (genreKey(seed.genre)) {
      arms.push({ genre: { equals: seed.genre!.trim(), mode: 'insensitive' } });
    }
    // The trigram index on `searchText` makes the token arms cheap; without a
    // corpus (old rows, backfill pending) only the identity arms run.
    for (const token of skeletonTokens(seed.searchText).slice(0, SQL_TOKEN_ARMS)) {
      arms.push({ searchText: { contains: token } });
    }
    if (arms.length === 0) return { seed: publicTrack(seed), tracks: [] };

    const candidates = await prisma.track.findMany({
      // A row with no measured stream cannot play: never put it in a radio
      // queue where every entry is expected to start.
      where: { id: { not: seed.id }, hiddenFromPublic: false, hasMeasuredStream: true, OR: arms },
      select: { ...TRACK_PUBLIC_SELECT, searchText: true },
      orderBy: { createdAt: 'desc' },
      take: RADIO_CANDIDATE_CAP,
    });

    return { seed: publicTrack(seed), tracks: publicTracks(pickRadioCandidates(seed, candidates, take)) };
  });
}
