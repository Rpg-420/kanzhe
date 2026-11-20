import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presenceFresh } from './rooms-ws';

test('presenceFresh honours the TTL and rejects future/unknown sightings', () => {
  assert.equal(presenceFresh(undefined, 1000), false);
  assert.equal(presenceFresh(null, 1000), false);
  assert.equal(presenceFresh(1000, 1000), true);
  assert.equal(presenceFresh(1000, 90_999), true);
  assert.equal(presenceFresh(1000, 91_001), false);
  assert.equal(presenceFresh(2000, 1000), false, 'a future timestamp is not evidence');
});
