import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from './auth';

test('hashPassword/verifyPassword round-trips and rejects wrong input', async () => {
  const stored = await hashPassword('s3cret-pass');
  assert.equal(await verifyPassword('s3cret-pass', stored), true);
  assert.equal(await verifyPassword('wrong', stored), false);
});

test('verifyPassword is safe on malformed stored values', async () => {
  assert.equal(await verifyPassword('x', 'garbage'), false);
  assert.equal(await verifyPassword('x', ''), false);
  assert.equal(await verifyPassword('x', 'salt:abcd'), false); // short/broken hash
});

test('hashes are salted — the same password never yields the same string', async () => {
  const [a, b] = await Promise.all([hashPassword('same-pass'), hashPassword('same-pass')]);
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('same-pass', a), true);
  assert.equal(await verifyPassword('same-pass', b), true);
});
