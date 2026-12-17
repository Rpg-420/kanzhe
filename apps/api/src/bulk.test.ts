/**
 * Pure-unit tests for the bulk helpers — deliberately DB-free. Importing ./bulk
 * loads the Prisma client module but never opens a connection; none of these
 * tests call a route or query the database.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_BULK_IDS,
  parseBulkIds,
  filterBulkPatch,
  escapeCsvCell,
  buildTracksCsv,
  createBulkConfirmToken,
  verifyBulkConfirmToken,
  bulkDeletePlan,
  bulkDeletePlanFromFound,
  BULK_DELETE_APPROVAL_KIND,
  type CsvTrackRow,
} from './bulk';
import { buildApprovalRequest } from './approval-gate';

// ── id parsing ─────────────────────────────────────────────────────────────

test('parseBulkIds keeps order, dedupes and rejects junk', () => {
  assert.deepEqual(parseBulkIds(['a', 'b', 'a']).ids, ['a', 'b']);
  assert.equal(parseBulkIds('a,b').error, 'لیست شناسهها باید آرایه باشد.');
  assert.equal(parseBulkIds([]).error, 'حداقل یک آهنگ لازم است.');
  assert.equal(parseBulkIds(['ok', '']).error, 'شناسه نامعتبر است.');
  assert.equal(parseBulkIds(['ok', 42]).error, 'شناسه نامعتبر است.');
  // Path traversal must never reach the filesystem / Prisma.
  assert.equal(parseBulkIds(['../etc/passwd']).error, 'شناسه نامعتبر است.');
});

test('parseBulkIds enforces the 200-id ceiling', () => {
  const ids = Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => `id${i}`);
  assert.match(parseBulkIds(ids).error ?? '', /200/);
  assert.equal(parseBulkIds(ids.slice(0, MAX_BULK_IDS)).ids.length, MAX_BULK_IDS);
});

// ── patch filtering ────────────────────────────────────────────────────────

test('filterBulkPatch keeps only safe scalar Track fields', () => {
  const result = filterBulkPatch({
    isFeatured: true,
    albumTitle: ' 一个新标题 ',
    artistId: 'artist-1',
    source: 'LOCAL',
    duration: 180,
    qualityBitrate: 320,
    hasMeasuredStream: false,
    gainDb: -3.5,
    peak: 0.9,
  });
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.data, {
    isFeatured: true,
    albumTitle: '一个新标题',
    artistId: 'artist-1',
    source: 'LOCAL',
    duration: 180,
    qualityBitrate: 320,
    hasMeasuredStream: false,
    gainDb: -3.5,
    peak: 0.9,
  });
});

test('filterBulkPatch rejects keys that can carry URLs, keys or JSON', () => {
  const result = filterBulkPatch({
    id: 'overwrite-me',
    slug: 'hijack',
    streamUrl: 'https://evil.example/a.mp3',
    sourceId: 'abc',
    sourceUrl: 'https://evil.example',
    searchText: 'poison',
    waveform: [1, 2, 3],
    createdAt: new Date().toISOString(),
    syncedLyrics: '[00:00.00]x',
    $set: { nested: true },
  });
  assert.equal(Object.keys(result.data).length, 0);
  assert.deepEqual(result.rejected.sort(), [
    '$set', 'createdAt', 'id', 'searchText', 'slug', 'sourceId', 'sourceUrl',
    'streamUrl', 'syncedLyrics', 'waveform',
  ].sort());
});

test('filterBulkPatch persists a sanitised genre like any other scalar', () => {
  const result = filterBulkPatch({ genre: '  rock  ', isFeatured: true });
  assert.deepEqual(result.ignored, []);
  assert.deepEqual(result.data, { genre: 'rock', isFeatured: true });
  assert.deepEqual(result.rejected, []);
});

test('filterBulkPatch type-checks values and splits good from bad keys', () => {
  const result = filterBulkPatch({
    isFeatured: 'yes', // must be boolean
    duration: -1,
    qualityBitrate: 12.5,
    coverUrl: 'javascript:alert(1)',
    artistId: null, // clearing the FK is legal
    albumTitle: null,
    title: '  ',
    peak: 99,
    unknownThing: 1,
  });
  assert.deepEqual(result.data, { artistId: null, albumTitle: null });
  assert.deepEqual(result.rejected.sort(), [
    'coverUrl', 'duration', 'isFeatured', 'peak', 'qualityBitrate', 'title', 'unknownThing',
  ].sort());
});

test('filterBulkPatch accepts only http(s) cover URLs and finite gain values', () => {
  assert.deepEqual(filterBulkPatch({ coverUrl: 'https://cdn.example/a.jpg' }).data, { coverUrl: 'https://cdn.example/a.jpg' });
  assert.deepEqual(filterBulkPatch({ coverUrl: 'httpx://nope' }).rejected, ['coverUrl']);
  assert.deepEqual(filterBulkPatch({ gainDb: Number.NaN }).rejected, ['gainDb']);
  assert.deepEqual(filterBulkPatch({ gainDb: null }).data, { gainDb: null });
  assert.deepEqual(filterBulkPatch({ patch: 1 }).rejected, ['patch']);
  assert.deepEqual(filterBulkPatch([]).rejected, ['patch']);
});

// ── CSV escaping ──────────────────────────────────────────────────────────

test('escapeCsvCell blocks spreadsheet formula injection', () => {
  for (const payload of ['=1+1', '+SUM(A1)', '-cmd|calc', '@HYPERLINK("x")', '\t=1', '  =IMPORTXML()']) {
    assert.equal(escapeCsvCell(payload), `"'${payload.replace(/"/g, '""')}"`, payload);
  }
  assert.equal(escapeCsvCell('\r=1'), `"'\r=1"`);
});

test('escapeCsvCell quotes RFC-4180 text and leaves numbers numeric', () => {
  assert.equal(escapeCsvCell('a,b'), '"a,b"');
  assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(escapeCsvCell(null), '""');
  assert.equal(escapeCsvCell(undefined), '""');
  assert.equal(escapeCsvCell(-3.5), '"-3.5"');
  assert.equal(escapeCsvCell(true), '"true"');
});

// ── CSV document ──────────────────────────────────────────────────────────

const row = (over: Partial<CsvTrackRow> = {}): CsvTrackRow => ({
  id: 't1',
  slug: 'a-track',
  title: 'Normal title',
  artistName: 'خواننده',
  artistId: null,
  albumTitle: null,
  source: 'LOCAL',
  isFeatured: false,
  duration: 180,
  qualityBitrate: 320,
  createdAt: new Date('2026-01-02T03:04:05.000Z'),
  coverUrl: null,
  ...over,
});

test('buildTracksCsv writes a BOM, a header and CRLF lines', () => {
  const csv = buildTracksCsv([row(), row({ id: 't2', title: 'Second' })]);
  assert.ok(csv.startsWith('\uFEFFid,slug,title,artistName,artistId,albumTitle,source,isFeatured,duration,qualityBitrate,createdAt,coverUrl'));
  assert.ok(csv.includes('\r\n'));
  assert.ok(!csv.includes('\n\r'));
  assert.equal(csv.split('\r\n').length, 3);
  assert.ok(csv.includes('"2026-01-02T03:04:05.000Z"'));
});

test('buildTracksCsv guards a hostile title while keeping Persian intact', () => {
  const csv = buildTracksCsv([row({ title: '=HYPERLINK("http://evil","click")', artistName: ' şek ' })]);
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"",""click"")"`));
  assert.ok(csv.includes('" şek "'));
});

test('buildTracksCsv of an empty selection is still a valid document', () => {
  const csv = buildTracksCsv([]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.equal(csv.split('\r\n').length, 1);
});

// ── confirm token ─────────────────────────────────────────────────────────

const NOW = 1_700_000_000_000;

test('confirm token round-trips for the actor and exact id set', () => {
  const ids = ['b', 'a'];
  const token = createBulkConfirmToken('admin-1', ids, NOW);
  assert.equal(verifyBulkConfirmToken(token, 'admin-1', ids, NOW), true);
  // Order of the submitted ids does not matter, the set does.
  assert.equal(verifyBulkConfirmToken(token, 'admin-1', ['a', 'b'], NOW), true);
});

test('confirm token is bound to actor, ids and expiry', () => {
  const token = createBulkConfirmToken('admin-1', ['a', 'b'], NOW);
  assert.equal(verifyBulkConfirmToken(token, 'admin-2', ['a', 'b'], NOW), false);
  assert.equal(verifyBulkConfirmToken(token, 'admin-1', ['a', 'c'], NOW), false);
  assert.equal(verifyBulkConfirmToken(token, 'admin-1', ['a'], NOW), false);
  assert.equal(verifyBulkConfirmToken(token, 'admin-1', ['a', 'b'], NOW + 5 * 60 * 1000 + 1), false);
  assert.equal(verifyBulkConfirmToken(token, 'admin-1', ['a', 'b'], NOW + 60_000), true);
});

test('confirm token rejects tampering and malformed input', () => {
  const token = createBulkConfirmToken('admin-1', ['a'], NOW);
  assert.equal(verifyBulkConfirmToken(`${token}x`, 'admin-1', ['a'], NOW), false);
  assert.equal(verifyBulkConfirmToken(token.slice(0, -2) + 'aa', 'admin-1', ['a'], NOW), false);
  assert.equal(verifyBulkConfirmToken(null, 'admin-1', ['a'], NOW), false);
  assert.equal(verifyBulkConfirmToken('', 'admin-1', ['a'], NOW), false);
  assert.equal(verifyBulkConfirmToken('a.b.c', 'admin-1', ['a'], NOW), false);
});

// ── approval plan (wired into the delete route) ───────────────────────────

test('bulkDeletePlan is canonical and order-independent', () => {
  assert.deepEqual(bulkDeletePlan(['b', 'a', 'b']), { ids: ['a', 'b'] });
  const first = buildApprovalRequest(BULK_DELETE_APPROVAL_KIND, bulkDeletePlan(['b', 'a']));
  const second = buildApprovalRequest(BULK_DELETE_APPROVAL_KIND, bulkDeletePlan(['a', 'b']));
  assert.equal(first.resourceId, second.resourceId);
  assert.equal(first.hash, second.hash);
  assert.equal(first.kind, 'tracks.bulk-delete');
  // A different selection is a different plan, hence a different approval.
  const other = buildApprovalRequest(BULK_DELETE_APPROVAL_KIND, bulkDeletePlan(['a', 'c']));
  assert.notEqual(first.resourceId, other.resourceId);
});

test('bulkDeletePlanFromFound binds the plan to the ids echoed in the 202 response', () => {
  const found = [{ id: 'b' }, { id: 'a' }];
  assert.deepEqual(bulkDeletePlanFromFound(found), { ids: ['a', 'b'] });
  // An id the request sent but the DB did not find must not enter the plan.
  const requested = bulkDeletePlan(['a', 'b', 'missing']);
  assert.notDeepEqual(bulkDeletePlanFromFound(found), requested);
  // Same set in another order is still the same approval plan.
  const first = buildApprovalRequest(BULK_DELETE_APPROVAL_KIND, bulkDeletePlanFromFound(found));
  const second = buildApprovalRequest(BULK_DELETE_APPROVAL_KIND, bulkDeletePlanFromFound([{ id: 'a' }, { id: 'b' }]));
  assert.equal(first.hash, second.hash);
});
