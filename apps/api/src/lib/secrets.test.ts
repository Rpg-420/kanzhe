/**
 * Encryption at rest is a behaviour change only for installs that opt in, so the
 * tests pin both sides of that line: with no key nothing is touched (an existing
 * install must not notice), and with a key every secret round-trips while a
 * tampered row is refused instead of silently signing or verifying.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SEAL_PREFIX,
  SecretEnvelopeError,
  SecretsKeyMissingError,
  isSealed,
  openSecret,
  openSecretSafe,
  sealSecret,
  secretsAtRestEnabled,
  secretsKey,
} from './secrets';

const env = { KANZHE_SECRET_KEY: 'unit-test-key-0123456789abcdef' } as NodeJS.ProcessEnv;
const otherEnv = { KANZHE_SECRET_KEY: 'a-completely-different-key-987654321' } as NodeJS.ProcessEnv;
const noKey = {} as NodeJS.ProcessEnv;

test('no key configured: sealing and opening are pass-through', () => {
  assert.equal(secretsAtRestEnabled(noKey), false);
  assert.equal(secretsKey(noKey), null);
  assert.equal(sealSecret('plain-token', noKey), 'plain-token');
  assert.equal(openSecret('plain-token', noKey), 'plain-token');
  assert.equal(sealSecret('', noKey), '');
  assert.equal(openSecret('', noKey), '');
});

test('a key is reported as enabled and produces an enc:v1 envelope', () => {
  assert.equal(secretsAtRestEnabled(env), true);
  const sealed = sealSecret('ghp_supersecret', env);
  assert.ok(isSealed(sealed));
  assert.ok(sealed.startsWith(SEAL_PREFIX));
  assert.equal(sealed.includes('ghp_supersecret'), false);
  assert.equal(openSecret(sealed, env), 'ghp_supersecret');
});

test('round-trips every shape a real secret takes', () => {
  for (const value of [
    'x'.repeat(1),
    '12345678901234567890123456789012345678901234567', // telegram bot token shape
    'JBSWY3DPEHPK3PXP', // TOTP shared secret
    'whsec_a1b2c3d4e5', // webhook signing secret
    JSON.stringify({ access_token: 'abc', refresh_token: 'def' }),
    'unicode-🔐-رمز-سر',
  ]) {
    assert.equal(openSecret(sealSecret(value, env), env), value);
  }
});

test('sealing is idempotent and never double-wraps', () => {
  const once = sealSecret('secret-value', env);
  assert.equal(sealSecret(once, env), once);
});

test('the same plaintext seals to different ciphertext each time (unique IV)', () => {
  const a = sealSecret('same-value', env);
  const b = sealSecret('same-value', env);
  assert.notEqual(a, b);
  assert.equal(openSecret(a, env), 'same-value');
  assert.equal(openSecret(b, env), 'same-value');
});

test('a tampered envelope is refused instead of returning garbage', () => {
  const sealed = sealSecret('sign-me', env);
  const body = sealed.slice(SEAL_PREFIX.length);
  const bytes = Buffer.from(body, 'base64url');
  bytes[bytes.length - 1] ^= 0x01; // flip one ciphertext bit
  const tampered = SEAL_PREFIX + bytes.toString('base64url');
  assert.throws(() => openSecret(tampered, env), SecretEnvelopeError);
  assert.equal(openSecretSafe(tampered, env), null);
});

test('a truncated envelope is refused', () => {
  assert.throws(() => openSecret(SEAL_PREFIX + 'AAAA', env), SecretEnvelopeError);
  assert.throws(() => openSecret(SEAL_PREFIX + Buffer.alloc(24).toString('base64url'), env), SecretEnvelopeError);
});

test('reading ciphertext without the key throws instead of guessing', () => {
  const sealed = sealSecret('needs-the-key', env);
  assert.throws(() => openSecret(sealed, noKey), SecretsKeyMissingError);
  assert.equal(openSecretSafe(sealed, noKey), null);
});

test('the wrong key cannot open a row', () => {
  const sealed = sealSecret('rotate-me', env);
  assert.throws(() => openSecret(sealed, otherEnv), SecretEnvelopeError);
});

test('plaintext rows survive alongside sealed ones (mixed-era reads)', () => {
  const sealed = sealSecret('new-row', env);
  assert.equal(openSecret('legacy-plaintext-row', env), 'legacy-plaintext-row');
  assert.equal(openSecret(sealed, env), 'new-row');
});

test('empty, null and undefined are all treated as "no secret"', () => {
  for (const value of ['', null, undefined]) {
    assert.equal(sealSecret(value, env), '');
    assert.equal(openSecret(value, env), '');
  }
});
