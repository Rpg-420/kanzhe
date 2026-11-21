import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterDuplicateTracks, durationsCompatible, durationWindow, duplicateMergePlan, DUPLICATE_MERGE_APPROVAL_KIND, type TrackRow } from './duplicates';
import { buildApprovalRequest } from './approval-gate';

/** A complete TrackRow with sensible defaults; tests override what matters. */
const row = (id: string, title: string, artistName: string, over: Partial<TrackRow> = {}): TrackRow => ({
  id,
  title,
  artistName,
  duration: 200,
  source: 'LOCAL',
  qualityBitrate: 320,
  hasMeasuredStream: true,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  _count: { playEvents: 0, likes: 0, playlistItems: 0 },
  ...over,
});

const idsInClusters = (clusters: ReturnType<typeof clusterDuplicateTracks>): Set<string> =>
  new Set(clusters.flatMap((c) => c.tracks.map((t) => t.id)));

test('clusterDuplicateTracks groups spelling variants that share a skeleton', () => {
  // "کتاب‌ها" (ZWNJ) vs "کتاب ها" (space) fold to one searchable string.
  const clusters = clusterDuplicateTracks([
    row('a', 'کتاب‌ها', 'شهره'),
    row('b', 'کتاب ها', 'شهره'),
  ]);
  assert.equal(clusters.length, 1);
  assert.deepEqual(new Set(clusters[0]!.tracks.map((t) => t.id)), new Set(['a', 'b']));
});

test('clusterDuplicateTracks leaves distinct recordings apart', () => {
  const clusters = clusterDuplicateTracks([
    row('a', 'کتاب‌ها', 'شهره'),
    row('b', 'jangava', 'mohsen'),
  ]);
  assert.equal(clusters.length, 0);
});

test('clusterDuplicateTracks drops singleton groups', () => {
  const clusters = clusterDuplicateTracks([row('only', 'yektaraz', 'khab')]);
  assert.equal(clusters.length, 0);
});

test('clusterDuplicateTracks skips rows whose key carries no signal', () => {
  // Titles/artists that fold to an empty skeleton must never cluster together.
  const clusters = clusterDuplicateTracks([
    row('e1', '!!!', '???'),
    row('e2', '', '   '),
  ]);
  assert.equal(clusters.length, 0);
  assert.equal(idsInClusters(clusters).size, 0);
});

test('clusterDuplicateTracks orders clusters by size, largest first', () => {
  const clusters = clusterDuplicateTracks([
    row('p1', 'duo', 'x'), row('p2', 'duo', 'x'),
    row('t1', 'trio', 'y'), row('t2', 'trio', 'y'), row('t3', 'trio', 'y'),
  ]);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0]!.tracks.length, 3);
  assert.equal(clusters[1]!.tracks.length, 2);
});

test('clusterDuplicateTracks maps the review report fields', () => {
  const clusters = clusterDuplicateTracks([
    row('a', 'same', 'artist', { qualityBitrate: 128, hasMeasuredStream: false, _count: { playEvents: 7, likes: 2, playlistItems: 1 } }),
    row('b', 'same', 'artist', { qualityBitrate: 320, hasMeasuredStream: true, _count: { playEvents: 0, likes: 0, playlistItems: 0 } }),
  ]);
  const [first] = clusters[0]!.tracks;
  assert.equal(first!.bitrate, 128);
  assert.equal(first!.hasStream, false);
  assert.equal(first!.plays, 7);
  assert.equal(first!.likes, 2);
  assert.equal(first!.inPlaylists, 1);
});

test('clusterDuplicateTracks splits one skeleton when the durations describe different arrangements', () => {
  // Same title/artist skeleton, a 3:12 studio take and a 5:40 live take: the old
  // skeleton-only grouping merged them, and the admin then merged two real
  // recordings into one row.
  const clusters = clusterDuplicateTracks([
    row('studio', 'khab', 'shahreh', { duration: 192 }),
    row('live', 'khab', 'shahreh', { duration: 340 }),
  ]);
  assert.equal(clusters.length, 2);
  // Each side is reported (so the panel can show both takes) while the review
  // action itself is a no-op on a one-track cluster.
  assert.deepEqual(clusters.map((c) => c.tracks.length), [1, 1]);
  assert.deepEqual(clusters.flatMap((c) => c.tracks.map((t) => t.id)).sort(), ['live', 'studio']);
});

test('clusterDuplicateTracks keeps a 4-second difference in one cluster', () => {
  // Encoder padding / re-encode drift: 200 s vs 204 s is still the same take.
  const clusters = clusterDuplicateTracks([
    row('a', 'khab', 'shahreh', { duration: 200 }),
    row('b', 'khab', 'shahreh', { duration: 204 }),
  ]);
  assert.equal(clusters.length, 1);
  assert.deepEqual(new Set(clusters[0]!.tracks.map((t) => t.id)), new Set(['a', 'b']));
});

test('clusterDuplicateTracks still groups a row with no duration', () => {
  // Unknown duration is not evidence of a different arrangement — it keeps the
  // previous behaviour (grouped) rather than silently dropping the row.
  const clusters = clusterDuplicateTracks([
    row('known', 'khab', 'shahreh', { duration: 192 }),
    row('unknown', 'khab', 'shahreh', { duration: 0 }),
  ]);
  assert.equal(clusters.length, 1);
  assert.deepEqual(new Set(clusters[0]!.tracks.map((t) => t.id)), new Set(['known', 'unknown']));
});

test('clusterDuplicateTracks does not chain a drift of durations into one cluster', () => {
  // 200 → 206 → 212 → 218 is each within 6 s of the next (inside the 8 s window
  // for these lengths), but a cluster is bounded by its anchor (its shortest
  // member), so 212 does not ride the chain onto 200.
  const clusters = clusterDuplicateTracks([
    row('d200', 'khab', 'shahreh', { duration: 200 }),
    row('d206', 'khab', 'shahreh', { duration: 206 }),
    row('d212', 'khab', 'shahreh', { duration: 212 }),
    row('d218', 'khab', 'shahreh', { duration: 218 }),
  ]);
  const sizes = clusters.map((c) => c.tracks.length).sort((a, b) => a - b);
  assert.deepEqual(sizes, [2, 2]);
  // The skeleton alone no longer names a cluster, so every key stays unique.
  assert.equal(new Set(clusters.map((c) => c.key)).size, clusters.length);
});

test('durationWindow floors at six seconds for short tracks', () => {
  assert.equal(durationWindow(200, 204), 8); // 4% of 200
  assert.equal(durationWindow(60, 62), 6); // 4% of 60 = 2.4 → floor 6
  assert.equal(durationsCompatible(60, 66), true);
  assert.equal(durationsCompatible(60, 67), false);
  assert.equal(durationsCompatible(0, 400), true); // unknown on one side
  assert.equal(durationsCompatible(200, Number.NaN), true);
});

// ── approval plan (wired into the merge route) ─────────────────────────────

test('duplicateMergePlan is canonical and order-independent', () => {
  // Mirrors mergeTracks: the keep id, duplicates and blanks never count as
  // rows to merge, so they must not change the plan (or its approval id).
  assert.deepEqual(duplicateMergePlan('keep', ['b', 'keep', 'a', 'b', '']), { keepId: 'keep', mergeIds: ['a', 'b'] });
  const first = buildApprovalRequest(DUPLICATE_MERGE_APPROVAL_KIND, duplicateMergePlan('keep', ['b', 'a']));
  const second = buildApprovalRequest(DUPLICATE_MERGE_APPROVAL_KIND, duplicateMergePlan('keep', ['a', 'b']));
  assert.equal(first.resourceId, second.resourceId);
  assert.equal(first.hash, second.hash);
  assert.equal(first.kind, 'duplicates.merge');
  // A different keep row is a different plan.
  const other = buildApprovalRequest(DUPLICATE_MERGE_APPROVAL_KIND, duplicateMergePlan('other', ['a', 'b']));
  assert.notEqual(first.resourceId, other.resourceId);
});

