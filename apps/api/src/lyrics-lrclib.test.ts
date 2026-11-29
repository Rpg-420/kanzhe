import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLrclibPayload } from './lyrics-lrclib';

test('parseLrclibPayload extracts synced and plain lyrics', () => {
  const out = parseLrclibPayload({
    syncedLyrics: '[00:12.00] سلام دنیا',
    plainLyrics: 'سلام دنیا',
  });
  assert.deepEqual(out, {
    syncedLyrics: '[00:12.00] سلام دنیا',
    plainLyrics: 'سلام دنیا',
  });
});

test('parseLrclibPayload handles search array and empty results', () => {
  const out = parseLrclibPayload([{ syncedLyrics: '[00:05.00] Line 1', plainLyrics: '' }]);
  assert.deepEqual(out, { syncedLyrics: '[00:05.00] Line 1', plainLyrics: null });
  assert.equal(parseLrclibPayload([]), null);
});
