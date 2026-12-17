import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Transform } from 'node:stream';
import { guardPipeline, rangeSliceHeaders, sliceRangeBody, streamCacheKey } from './stream';

function chunkSource(chunks: Buffer[]): Readable {
  return Readable.from(chunks);
}

test('sliceRangeBody serves only the requested window and stops early', async () => {
  const body = sliceRangeBody(chunkSource([Buffer.from('abcdefghij')]), { start: 2, end: 5 });
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  assert.equal(Buffer.concat(chunks).toString(), 'cdef');
});

test('rangeSliceHeaders never emits the invalid bytes 0-/* form', () => {
  const unknownTotal = rangeSliceHeaders({ start: 0, end: null }, null, 'audio/mpeg');
  assert.equal('content-range' in unknownTotal, false);
  assert.equal('content-length' in unknownTotal, false);
  assert.equal(unknownTotal['content-type'], 'audio/mpeg');

  const boundedUnknown = rangeSliceHeaders({ start: 0, end: 499 }, null, 'audio/mpeg');
  assert.equal('content-range' in boundedUnknown, false);
  assert.equal(boundedUnknown['content-length'], '500');

  const known = rangeSliceHeaders({ start: 0, end: 499 }, 1000, 'audio/mpeg');
  assert.equal(known['content-range'], 'bytes 0-499/1000');
  assert.equal(known['content-length'], '500');
});

test('streamCacheKey changes with the resolved URL so promote/repair invalidates it', () => {
  const first = streamCacheKey('track-1', '128', 'https://cdn.example/a.mp3');
  const second = streamCacheKey('track-1', '128', 'https://cdn.example/b.mp3');
  assert.notEqual(first, second);
  assert.equal(first, streamCacheKey('track-1', '128', 'https://cdn.example/a.mp3'));
  assert.match(streamCacheKey('track-1', undefined, 'https://cdn.example/a.mp3'), /^stream:track-1:default:[0-9a-f]{12}$/);
});

test('destroying the source of a sliced body is reported to onFatal, not uncaught', async () => {
  const source = new Readable({ read() {} });
  const body = sliceRangeBody(source, { start: 0, end: 10 });
  const guard = new Transform({
    transform(chunk, _enc, cb) {
      cb(null, chunk);
    },
  });
  let fatal = 0;
  const out = guardPipeline(body, guard, () => {
    fatal += 1;
  });
  out.on('error', () => undefined);
  out.resume();
  await new Promise((resolve) => setImmediate(resolve));
  source.destroy(new Error('upstream boom'));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(fatal >= 1, 'onFatal should run at least once');
});

test('an error in the guard stream tears down the body stream', async () => {
  const source = new Readable({ read() {} });
  const body = sliceRangeBody(source, { start: 0, end: 10 });
  const guard = new Transform({
    transform(_chunk, _enc, cb) {
      cb(new Error('guard refused'));
    },
  });
  let fatal = 0;
  const out = guardPipeline(body, guard, () => {
    fatal += 1;
  });
  out.on('error', () => undefined);
  out.resume();
  source.push(Buffer.from('hello'));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(fatal >= 1);
  assert.equal(body.destroyed, true);
});
