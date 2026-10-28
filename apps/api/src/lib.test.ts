import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, probeStream, why, csvCell } from './lib';

test('slugify lowercases, collapses separators, and prefixes', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
  assert.equal(slugify('Hello World', 'rj'), 'rj-hello-world');
  assert.equal(slugify('سلام دنیا'), 'سلام-دنیا');
});

test('slugify never returns an empty string', () => {
  assert.equal(slugify('!!!'), 'x');
  assert.equal(slugify('!!!', 'seed'), 'seed-x');
});

test('probeStream rejects an unreachable URL (no invented streams)', async () => {
  assert.equal(await probeStream('http://127.0.0.1:1/definitely-not-a-stream'), false);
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
  for (const formula of ['=SUM(A1)', '+1', '-1+1', '@import', '\tcmd']) {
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
