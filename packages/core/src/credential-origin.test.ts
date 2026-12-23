import assert from 'node:assert/strict';
import { test } from 'node:test';
import { credentialHeadersFor } from './credential-origin';

test('credentials are restricted to the exact API origin', () => {
  const headers = { Authorization: 'Bearer fixture' };
  assert.deepEqual(credentialHeadersFor('https://api.test/stream', 'https://api.test', headers), headers);
  assert.deepEqual(credentialHeadersFor('https://cdn.test/a', 'https://api.test', headers), {});
  assert.deepEqual(credentialHeadersFor('https://api.test.evil/a', 'https://api.test', headers), {});
  assert.deepEqual(credentialHeadersFor('//evil.test/a', 'https://api.test', headers), {});
  assert.deepEqual(credentialHeadersFor('file:///a', 'https://api.test', headers), {});
  assert.deepEqual(credentialHeadersFor('/api/v1/a', 'https://api.test', headers), headers);
});
