import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planByteRange } from './media-file';

test('no range means the whole file', () => {
  assert.deepEqual(planByteRange(undefined, 1000), { mode: 'full' });
  assert.deepEqual(planByteRange('', 1000), { mode: 'full' });
  assert.deepEqual(planByteRange('bytes=0-', 1000), { mode: 'partial', start: 0, end: 999 });
});

test('an explicit end is clamped to the file', () => {
  assert.deepEqual(planByteRange('bytes=100-500', 1000), { mode: 'partial', start: 100, end: 500 });
  assert.deepEqual(planByteRange('bytes=100-99999', 1000), { mode: 'partial', start: 100, end: 999 });
});

test('an open-ended range is chunked, not streamed to infinity', () => {
  assert.deepEqual(planByteRange('bytes=5000000-', 100_000_000), { mode: 'partial', start: 5_000_000, end: 5_999_999 });
});

test('a suffix range reads the tail of the file', () => {
  assert.deepEqual(planByteRange('bytes=-128', 1000), { mode: 'partial', start: 872, end: 999 });
  assert.deepEqual(planByteRange('bytes=-5000', 1000), { mode: 'partial', start: 0, end: 999 });
  assert.deepEqual(planByteRange('bytes=-0', 1000), { mode: 'unsatisfiable' });
});

test('an inverted range is unsatisfiable instead of returning the rest of the file', () => {
  assert.deepEqual(planByteRange('bytes=500-100', 1000), { mode: 'unsatisfiable' });
  assert.deepEqual(planByteRange('bytes=999-0', 1000), { mode: 'unsatisfiable' });
});

test('a start past the end is unsatisfiable, and so is any RANGE on an empty file', () => {
  assert.deepEqual(planByteRange('bytes=1000-', 1000), { mode: 'unsatisfiable' });
  assert.deepEqual(planByteRange('bytes=0-10', 0), { mode: 'unsatisfiable' });
});

test('an empty file with no range is served as an empty 200, not a 416', () => {
  // The old code answered 416 for `GET /media/x` on a 0-byte file even though the
  // client never asked for a range; a media element treats that as a dead track.
  assert.deepEqual(planByteRange(undefined, 0), { mode: 'full' });
  assert.deepEqual(planByteRange('', 0), { mode: 'full' });
});

test('junk headers are ignored rather than answered with a 416', () => {
  assert.deepEqual(planByteRange('items=0-10', 1000), { mode: 'full' });
  assert.deepEqual(planByteRange('bytes=-', 1000), { mode: 'full' });
  assert.deepEqual(planByteRange('other=0-1,bytes=10-20', 1000), { mode: 'full' });
});
