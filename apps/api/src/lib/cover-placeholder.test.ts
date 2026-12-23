import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { fallbackCoverPng } from './cover-placeholder';

test('missing-cover fallback is a deterministic valid RGB PNG', () => {
  const a = fallbackCoverPng('00000000-0000-0000-0000-000000000001');
  const b = fallbackCoverPng('00000000-0000-0000-0000-000000000001');
  const c = fallbackCoverPng('00000000-0000-0000-0000-000000000002');
  assert.deepEqual(a.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(a.readUInt32BE(16), 256);
  assert.equal(a.readUInt32BE(20), 256);
  assert.ok(a.equals(b));
  assert.ok(!a.equals(c));
  const idatAt = a.indexOf(Buffer.from('IDAT'));
  assert.ok(idatAt > 0);
  const len = a.readUInt32BE(idatAt - 4);
  const raw = inflateSync(a.subarray(idatAt + 4, idatAt + 4 + len));
  assert.equal(raw.length, 256 * (256 * 3 + 1));
  assert.ok(raw.every((byte, i) => i % 769 !== 0 || byte === 0));
});
