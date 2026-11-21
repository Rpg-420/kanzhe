import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Fastify from 'fastify';
import {
  MAX_TAKE_BYTES,
  decodeTakeBlob,
  isValidTakeId,
  normalizeDurationMs,
  normalizeLyricHash,
  normalizeMimeType,
  normalizeTimingScore,
  normalizeTrackId,
  parseTakeBody,
  publicTake,
  registerKaraokeRoutes,
  takeFilePath,
  type TakeMetadata,
} from './karaoke';

const B64 = Buffer.from('hello karaoke').toString('base64');

test('normalizeTrackId keeps a real id, trims, and rejects junk', () => {
  assert.equal(normalizeTrackId('  trk-42  '), 'trk-42');
  assert.equal(normalizeTrackId(''), null);
  assert.equal(normalizeTrackId('   '), null);
  assert.equal(normalizeTrackId(42), null);
  assert.equal(normalizeTrackId(null), null);
  assert.equal(normalizeTrackId('x'.repeat(201)), null);
});

test('normalizeMimeType accepts audio with an optional codec, rejects other content', () => {
  assert.equal(normalizeMimeType(' audio/webm;codecs=opus '), 'audio/webm;codecs=opus');
  assert.equal(normalizeMimeType('audio/ogg'), 'audio/ogg');
  assert.equal(normalizeMimeType('audio/mp4'), 'audio/mp4');
  assert.equal(normalizeMimeType('text/html'), null);
  assert.equal(normalizeMimeType('audio/../../etc/passwd'), null);
  assert.equal(normalizeMimeType(''), null);
  assert.equal(normalizeMimeType(undefined), null);
});

test('normalizeDurationMs bounds and rounds the recording clock', () => {
  assert.equal(normalizeDurationMs(0), 0);
  assert.equal(normalizeDurationMs(1234.6), 1235);
  assert.equal(normalizeDurationMs(7_200_000), 7_200_000);
  assert.equal(normalizeDurationMs(-1), null);
  assert.equal(normalizeDurationMs(Number.NaN), null);
  assert.equal(normalizeDurationMs(Number.POSITIVE_INFINITY), null);
  assert.equal(normalizeDurationMs(7_200_001), null);
  assert.equal(normalizeDurationMs('1000'), null);
});

test('normalizeLyricHash case-folds the FNV-1a snapshot hash', () => {
  assert.equal(normalizeLyricHash('AB12CD34'), 'ab12cd34');
  assert.equal(normalizeLyricHash('  deadbeefcafe  '), 'deadbeefcafe');
  assert.equal(normalizeLyricHash('xyz12345'), null);
  assert.equal(normalizeLyricHash('abc'), null);
  assert.equal(normalizeLyricHash(12345), null);
});

test('normalizeTimingScore treats absence as null and rejects broken scores', () => {
  assert.equal(normalizeTimingScore(undefined), null);
  assert.equal(normalizeTimingScore(null), null);
  assert.equal(normalizeTimingScore(0), 0);
  assert.equal(normalizeTimingScore(100), 100);
  assert.equal(normalizeTimingScore(42.4), 42);
  assert.equal(normalizeTimingScore(-1), null);
  assert.equal(normalizeTimingScore(101), null);
  assert.equal(normalizeTimingScore(Number.NaN), null);
  assert.equal(normalizeTimingScore('50'), null);
});

test('decodeTakeBlob accepts canonical base64 and data URLs, rejects malformed or oversize', () => {
  assert.equal(decodeTakeBlob(B64)?.toString('utf8'), 'hello karaoke');
  assert.equal(decodeTakeBlob(`data:audio/webm;base64,${B64}`)?.toString('utf8'), 'hello karaoke');
  assert.equal(decodeTakeBlob(''), null);
  assert.equal(decodeTakeBlob(123), null);
  assert.equal(decodeTakeBlob('not base64!'), null);
  // Buffer.from is lenient; a non-canonical encoding must not be accepted.
  assert.equal(decodeTakeBlob('YR=='), null);
  assert.equal(decodeTakeBlob(B64, 3), null);
  assert.equal(decodeTakeBlob(Buffer.alloc(MAX_TAKE_BYTES + 1).toString('base64')), null);
});

test('parseTakeBody is the one strict gate for an upload', () => {
  const valid = {
    trackId: 'tr-1',
    blob: B64,
    mimeType: 'audio/webm;codecs=opus',
    durationMs: 4200,
    lyricHash: 'a1b2c3d4',
    timingScore: 86,
  };
  const parsed = parseTakeBody(valid);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.trackId, 'tr-1');
    assert.equal(parsed.value.mimeType, 'audio/webm;codecs=opus');
    assert.equal(parsed.value.durationMs, 4200);
    assert.equal(parsed.value.lyricHash, 'a1b2c3d4');
    assert.equal(parsed.value.timingScore, 86);
    assert.equal(parsed.value.bytes.toString('utf8'), 'hello karaoke');
  }

  // Timing score is optional.
  const withoutScore = parseTakeBody({ ...valid, timingScore: undefined });
  assert.equal(withoutScore.ok, true);
  if (withoutScore.ok) assert.equal(withoutScore.value.timingScore, null);

  for (const [field, value] of [
    ['trackId', ''],
    ['mimeType', 'text/plain'],
    ['durationMs', -5],
    ['lyricHash', 'nope'],
    ['timingScore', 101],
    ['blob', '%%%'],
  ] as const) {
    const bad = parseTakeBody({ ...valid, [field]: value });
    assert.equal(bad.ok, false, `${field} should be rejected`);
    assert.ok(!bad.ok && bad.error.length > 0);
  }
  assert.equal(parseTakeBody(null).ok, false);
  assert.equal(parseTakeBody('not an object').ok, false);
});

test('takeFilePath is a quarantine guard: ids cannot escape .karaoke', () => {
  const id = '123e4567-e89b-12d3-a456-426614174000';
  assert.ok(isValidTakeId(id));
  assert.equal(isValidTakeId('../outside'), false);
  assert.equal(isValidTakeId('..'), false);
  assert.equal(isValidTakeId('a/b'), false);
  assert.equal(isValidTakeId('x'.repeat(65)), false);

  const meta = takeFilePath(id, 'json');
  const blob = takeFilePath(id, 'bin');
  assert.equal(path.dirname(meta), path.dirname(blob));
  assert.equal(path.basename(meta), `${id}.json`);
  assert.equal(path.basename(blob), `${id}.bin`);
  assert.throws(() => takeFilePath('../evil', 'json'), /bad take id/);
  assert.throws(() => takeFilePath('..', 'bin'), /bad take id/);
});

test('publicTake never exposes the owner id', () => {
  const meta: TakeMetadata = {
    id: 'take-0001',
    ownerId: 'secret-user-id',
    trackId: 'tr-1',
    mimeType: 'audio/webm',
    durationMs: 1000,
    lyricHash: 'abcd1234',
    timingScore: 70,
    bytes: 12,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const pub = publicTake(meta);
  assert.equal(JSON.stringify(pub).includes('secret-user-id'), false);
  assert.equal(pub.downloadUrl, '/api/v1/karaoke/takes/take-0001/blob');
  assert.equal(pub.timingScore, 70);
});

test('every take route requires an interactive session', async (t) => {
  const app = Fastify();
  await app.register(registerKaraokeRoutes);
  t.after(() => void app.close());

  const cases: Array<{ method: 'GET' | 'POST' | 'DELETE'; url: string; payload?: object }> = [
    { method: 'GET', url: '/api/v1/karaoke/takes' },
    { method: 'POST', url: '/api/v1/karaoke/takes', payload: { trackId: 'tr-1' } },
    { method: 'GET', url: '/api/v1/karaoke/takes/take-0001' },
    { method: 'GET', url: '/api/v1/karaoke/takes/take-0001/blob' },
    { method: 'DELETE', url: '/api/v1/karaoke/takes/take-0001' },
  ];
  for (const { method, url, payload } of cases) {
    const res = await app.inject({ method, url, payload });
    assert.equal(res.statusCode, 401, `${method} ${url}`);
  }
});
