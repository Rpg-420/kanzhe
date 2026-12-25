import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { artistKey, pickRadioCandidates, skeletonTokens, RADIO_CANDIDATE_CAP } from './radio';

interface Row {
  id: string;
  artistId: string | null;
  artistName?: string | null;
  genre?: string | null;
  source: string;
  searchText: string | null;
}

const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  artistId: null,
  artistName: null,
  genre: null,
  source: 'LOCAL',
  searchText: null,
  ...over,
});

const seed: Row = { id: 'seed', artistId: 'artist-1', artistName: 'Tantei', source: 'LOCAL', searchText: 'tantei ｜ تانتی ｜ tnt' };

/** Deterministic RNG (mulberry32) so the shuffle order is reproducible in CI. */
function seeded(seedValue: number): () => number {
  let a = seedValue >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ids = (rows: Row[]) => rows.map((r) => r.id);

/* ── HTTP-level coverage (needs a live database, skipped otherwise) ─────── */

let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const created: string[] = [];

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;
});

after(async () => {
  if (!db || !app) return;
  await prisma.track.deleteMany({ where: { id: { in: created } } }).catch(() => undefined);
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('the radio route finds a same-artist row whose casing and spacing differ', async () => {
  const artist = `Casefold Artist ${stamp}`;
  const create = async (suffix: string, artistName: string) => {
    const slug = `radio-case-${suffix}-${stamp}`;
    const track = await prisma.track.create({
      data: {
        slug,
        title: `Radio Case ${suffix} ${stamp}`,
        artistName,
        streamUrl: `/api/v1/media/${slug}`,
        sourceId: slug,
        source: 'LOCAL',
        searchText: null,
        // The radio only queues rows that can actually play.
        hasMeasuredStream: true,
      },
    });
    created.push(track.id);
    return track;
  };

  const seedTrack = await create('seed', artist);
  // The SQL arm used to compare artistName with exact equality, which missed
  // every imported row carrying the same artist in a different case.
  const sameArtist = await create('same', `  ${artist.toLowerCase()}  `);
  const other = await create('other', `Different Artist ${stamp}`);

  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${seedTrack.id}/radio?limit=20` });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { tracks: Array<{ id: string }> };
  const returned = body.tracks.map((t) => t.id);
  assert.ok(returned.includes(sameArtist.id), 'case/space-folded artist name is found by the SQL arm');
  assert.equal(returned.includes(other.id), false, 'an unrelated artist is not returned');
  assert.equal(returned.includes(seedTrack.id), false, 'the seed itself is never returned');
});

withDb('the radio route finds a same-genre row by SQL arm and skips unmeasured rows', async () => {
  const genre = `TestGenre-${stamp}`;
  const create = async (suffix: string, over: { genre?: string | null; measured?: boolean } = {}) => {
    const slug = `radio-genre-${suffix}-${stamp}`;
    const track = await prisma.track.create({
      data: {
        slug,
        title: `Radio Genre ${suffix} ${stamp}`,
        artistName: `Genre Artist ${suffix} ${stamp}`,
        genre: over.genre ?? null,
        streamUrl: `/api/v1/media/${slug}`,
        sourceId: slug,
        source: 'LOCAL',
        searchText: null,
        hasMeasuredStream: over.measured ?? true,
      },
    });
    created.push(track.id);
    return track;
  };

  const seedTrack = await create('seed', { genre });
  const sameGenre = await create('same', { genre });
  const unmeasured = await create('unmeasured', { genre, measured: false });
  const noGenre = await create('none');

  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${seedTrack.id}/radio?limit=20` });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { tracks: Array<{ id: string }> };
  const returned = body.tracks.map((t) => t.id);
  assert.ok(returned.includes(sameGenre.id), 'same-genre track is found');
  assert.equal(returned.includes(unmeasured.id), false, 'unmeasured track is never queued');
  assert.equal(returned.includes(noGenre.id), false, 'untagged unrelated track is not returned');
});

/* ── pure selection logic ────────────────────────────────────────────────── */

test('artistKey folds case, surrounding and repeated whitespace', () => {
  assert.equal(artistKey('  Casefold   Artist  '), 'casefold artist');
  assert.equal(artistKey(null), '');
  assert.equal(artistKey(undefined), '');
});

test('skeletonTokens takes the skeleton arm and emits trigrams', () => {
  assert.deepEqual(skeletonTokens('tantei ｜ تانتی ｜ tntx'), ['tnt', 'ntx']);
  assert.deepEqual(skeletonTokens('bare'), ['bar', 'are']); // 4 letters → two windows
  assert.deepEqual(skeletonTokens('ab'), []); // shorter than one window
  assert.deepEqual(skeletonTokens(null), []);
});

test('pickRadioCandidates never returns the seed itself', () => {
  const picked = pickRadioCandidates(seed, [seed, row('a', { artistId: 'artist-1' })], 10, seeded(1));
  assert.deepEqual(ids(picked), ['a']);
});

test('pickRadioCandidates ranks artist matches above a skeleton-only match', () => {
  const picked = pickRadioCandidates(
    seed,
    [
      row('skeleton', { artistId: 'other', searchText: 'tantei ｜ تانتی ｜ tnt' }),
      row('same-artist', { artistId: 'artist-1' }),
    ],
    10,
    seeded(7),
  );
  assert.deepEqual(ids(picked), ['same-artist', 'skeleton']);
});

test('pickRadioCandidates ignores a bare same-source match — LOCAL is every import', () => {
  // Source alone used to score +1, which filled the radio with unrelated
  // archives; it is now only a tie-break between rows that already matched.
  const picked = pickRadioCandidates(seed, [row('src-only', { artistId: 'other' })], 10, seeded(3));
  assert.deepEqual(picked, []);
});

test('pickRadioCandidates matches the artist by name when artistId is null', () => {
  // Most imported rows carry artistName but no linked Artist row.
  const seedByName: Row = { id: 's2', artistId: null, artistName: '   هاتف  ', source: 'LOCAL', searchText: null };
  const picked = pickRadioCandidates(
    seedByName,
    [row('same', { artistId: null, artistName: 'هاتف' }), row('other', { artistId: null, artistName: 'دیگر' })],
    10,
    seeded(5),
  );
  assert.deepEqual(ids(picked), ['same']);
});

test('pickRadioCandidates drops rows with no similarity signal at all', () => {
  const picked = pickRadioCandidates(seed, [row('unrelated', { artistId: 'x', source: 'GLOBAL', searchText: 'zzz ｜ zzz ｜ zzz' })], 10);
  assert.deepEqual(picked, []);
});

test('pickRadioCandidates matches on a shared skeleton token', () => {
  const picked = pickRadioCandidates(seed, [row('skeleton', { source: 'GLOBAL', searchText: 'tntey ｜ تانتی ｜ tntey' })], 10);
  assert.deepEqual(ids(picked), ['skeleton']);
});

test('pickRadioCandidates dedupes repeated ids', () => {
  const picked = pickRadioCandidates(seed, [row('a', { artistId: 'artist-1' }), row('a', { artistId: 'artist-1' })], 10);
  assert.deepEqual(ids(picked), ['a']);
});

test('pickRadioCandidates honours the cap and clamps to the hard maximum', () => {
  const many = Array.from({ length: 80 }, (_, i) => row(`t${i}`, { artistId: 'artist-1' }));
  assert.equal(pickRadioCandidates(seed, many, 5).length, 5);
  assert.equal(pickRadioCandidates(seed, many, 999).length, 50);
  assert.equal(pickRadioCandidates(seed, many, 0).length, 20); // default when absent
});

test('pickRadioCandidates shuffles within a tier (order is not the input order)', () => {
  const many = Array.from({ length: 20 }, (_, i) => row(`t${i}`, { artistId: 'artist-1' }));
  const picked = pickRadioCandidates(seed, many, RADIO_CANDIDATE_CAP, seeded(42));
  assert.equal(picked.length, 20);
  assert.notDeepEqual(ids(picked), ids(many));
  // Same input + same rng → same output, so a failing case is reproducible.
  assert.deepEqual(ids(picked), ids(pickRadioCandidates(seed, many, RADIO_CANDIDATE_CAP, seeded(42))));
});

test('pickRadioCandidates matches a name-only candidate for a linked seed', () => {
  // The seed has an artistId but most imports do not: the name arm must still
  // fire, otherwise "more from this artist" misses exactly those rows.
  const picked = pickRadioCandidates(seed, [row('name-only', { artistId: null, artistName: '  tantei  ' })], 10, seeded(3));
  assert.deepEqual(ids(picked), ['name-only']);
});

test('pickRadioCandidates treats a shared genre as a weak similarity signal', () => {
  const seedGenre: Row = { ...seed, genre: 'Hip-Hop/Rap' };
  const picked = pickRadioCandidates(
    seedGenre,
    [
      row('tagged', { genre: '  hip-hop/rap ', source: 'GLOBAL' }),
      row('other', { genre: 'Classical', source: 'GLOBAL' }),
    ],
    10,
    seeded(9),
  );
  assert.deepEqual(ids(picked), ['tagged']);
});

test('pickRadioCandidates ranks artist over genre-only, and same-source breaks ties', () => {
  const seedGenre: Row = { ...seed, id: 'seed', artistId: 'artist-1', genre: 'Pop' };
  const picked = pickRadioCandidates(
    seedGenre,
    [
      row('genre-only', { genre: 'Pop', source: 'GLOBAL' }),
      row('artist', { artistId: 'artist-1', source: 'GLOBAL' }),
      row('genre-same-source', { genre: 'Pop', source: 'LOCAL' }),
    ],
    10,
    seeded(11),
  );
  // Artist match (4) beats genre+source (2); genre-only without the seed's source (1) is last.
  assert.equal(picked[0]!.id, 'artist');
  assert.equal(picked[1]!.id, 'genre-same-source');
  assert.equal(picked[2]!.id, 'genre-only');
});

test('pickRadioCandidates never matches two untagged rows on an empty genre', () => {
  const bare: Row = { id: 'seed', artistId: null, artistName: null, source: 'LOCAL', searchText: null };
  const picked = pickRadioCandidates(bare, [row('a', { genre: null }), row('b', { genre: '  ' })], 10);
  assert.deepEqual(picked, []);
});

test('pickRadioCandidates returns nothing for a seed with no artist and no corpus', () => {
  // Nothing on the row can prove similarity, and "same source" is not a signal
  // (every local import is LOCAL), so an empty radio beats a random one.
  const bare: Row = { id: 'seed', artistId: null, artistName: null, source: 'LOCAL', searchText: null };
  const picked = pickRadioCandidates(bare, [row('a', { source: 'LOCAL' }), row('b', { source: 'GLOBAL' })], 10);
  assert.deepEqual(picked, []);
});
