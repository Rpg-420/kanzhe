import http from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, probeStream, why, csvCell, asBool, publicTrack, publicTracks } from './lib';
import { assertPublicUrl, UnsafeUrlError } from './lib/url-guard';

test('slugify lowercases, collapses separators, and prefixes', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
  assert.equal(slugify('Hello World', 'rj'), 'rj-hello-world');
  assert.equal(slugify('سلام دنیا'), 'سلام-دنیا');
});

test('slugify never returns an empty string', () => {
  assert.equal(slugify('!!!'), 'x');
  assert.equal(slugify('!!!', 'seed'), 'seed-x');
});

test('assertPublicUrl blocks loopback, private, link-local and non-http targets', async () => {
  // Test the guard directly (not via an unreachable port): this test cannot
  // pass if the guard is removed or its private-range checks are weakened.
  for (const url of [
    'http://127.0.0.1:8080/x',
    'http://localhost:4599/hook',
    'http://10.0.0.5/x',
    'http://169.254.169.254/latest/meta-data/',
    'file:///etc/passwd',
  ]) {
    await assert.rejects(() => assertPublicUrl(url), UnsafeUrlError, url);
  }
  const ok = await assertPublicUrl('http://8.8.8.8/x');
  assert.equal(ok.hostname, '8.8.8.8');
});

test('probeStream refuses a live local audio server (SSRF guard is live)', async (t) => {
  // A *real* listener on an ephemeral port: without the guard this would probe
  // as an audio stream and the assertion would flip to true.
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'audio/mpeg' });
    res.end('ID3\u0004\u0000\u0000');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  assert.equal(await probeStream(`http://127.0.0.1:${port}/track.mp3`), false);
});

test('why() collapses a multi-line error to its first non-empty line', () => {
  const err = new Error('\nInvalid `prisma.track.findMany()` invocation\n\nCan\'t reach database server');
  assert.equal(why(err), 'Invalid `prisma.track.findMany()` invocation');
});

test('csvCell quotes cells and defuses spreadsheet formulas', () => {
  assert.equal(csvCell('plain'), '"plain"');
  assert.equal(csvCell('a"b'), '"a""b"');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell({ a: 1 }), '"{""a"":1}"');
  for (const formula of ['=SUM(A1)', '+1', '-1+1', '@import', '\tcmd', '  =SUM(A1)', '\t+SUM(A1)', '\r@ping', '\n-1+1']) {
    assert.equal(csvCell(formula), `"'${formula.replace(/"/g, '""')}"`, formula);
  }
});

test('why() tolerates non-Errors and truncates long reasons', () => {
  assert.equal(why('boom'), 'boom');
  assert.equal(why(null), 'null');
  const long = why('x'.repeat(500));
  assert.equal(long.length, 198);
  assert.ok(long.endsWith('…'));
});

test('asBool never turns the string "false" into true', () => {
  // The regression: `Boolean(body.isPublic)` published a private playlist.
  assert.equal(Boolean('false'), true);
  assert.equal(asBool('false'), false);
  assert.equal(asBool('0'), false);
  assert.equal(asBool('true'), true);
  assert.equal(asBool('1'), true);
  assert.equal(asBool(false), false);
  assert.equal(asBool(true), true);
  assert.equal(asBool(0), false);
  assert.equal(asBool(1), true);
});

test('asBool falls back for anything it does not understand', () => {
  assert.equal(asBool(undefined), false);
  assert.equal(asBool(null), false);
  assert.equal(asBool({}), false);
  assert.equal(asBool('yes'), false);
  assert.equal(asBool('yes', true), true);
  assert.equal(asBool(2, true), true);
});

test('publicTrack drops every server-internal column', () => {
  const row = {
    id: 't1',
    title: 'پرواز من',
    streamUrl: '/api/v1/media/x',
    sourceUrl: 'D:\\music\\x.mp3',
    sourceId: 'local-x',
    searchText: 'پرواز من محسن یگانه',
    syncedLyrics: '[00:01]…',
  };
  const safe = publicTrack(row);
  assert.deepEqual(Object.keys(safe).sort(), ['id', 'streamUrl', 'title']);
  // The source row is untouched (callers may still need the path internally).
  assert.equal(row.sourceUrl, 'D:\\music\\x.mp3');
  assert.equal(publicTracks([row, row]).length, 2);
  assert.ok(publicTracks([row]).every((t) => !('sourceUrl' in t)));
});
