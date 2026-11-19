import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickRadioCandidates, skeletonTokens, RADIO_CANDIDATE_CAP } from './radio';

interface Row {
  id: string;
  artistId: string | null;
  artistName?: string | null;
  source: string;
  searchText: string | null;
}

const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  artistId: null,
  artistName: null,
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

test('pickRadioCandidates returns nothing for a seed with no artist and no corpus', () => {
  // Nothing on the row can prove similarity, and "same source" is not a signal
  // (every local import is LOCAL), so an empty radio beats a random one.
  const bare: Row = { id: 'seed', artistId: null, artistName: null, source: 'LOCAL', searchText: null };
  const picked = pickRadioCandidates(bare, [row('a', { source: 'LOCAL' }), row('b', { source: 'GLOBAL' })], 10);
  assert.deepEqual(picked, []);
});
