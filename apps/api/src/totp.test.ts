import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
  TOTP_SECRET_BYTES,
  TOTP_WINDOW,
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  generateTotpSecret,
  totpCode,
  verifyTotp,
} from './totp';

/** RFC 4226 / RFC 6238 Appendix B secret: the ASCII bytes of "12345678901234567890". */
const RFC_SECRET_B32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('base32Encode / base32Decode use the RFC 4648 alphabet', () => {
  assert.equal(base32Encode(Buffer.alloc(0)), '');
  assert.equal(base32Encode(Buffer.from('f')), 'MY');
  assert.equal(base32Encode(Buffer.from('fo')), 'MZXQ');
  assert.equal(base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
  assert.equal(base32Decode('MZXW6YTBOI').toString('utf8'), 'foobar');
  assert.equal(base32Decode(RFC_SECRET_B32).toString('ascii'), '12345678901234567890');
});

test('base32Decode tolerates lowercase, padding and separators', () => {
  assert.equal(base32Decode('mzxw6ytboi').toString('utf8'), 'foobar');
  assert.equal(base32Decode('MZXW6YTBOI====').toString('utf8'), 'foobar');
  assert.equal(base32Decode('MZXW-6YT BOI').toString('utf8'), 'foobar');
  assert.equal(base32Decode('').length, 0);
  assert.throws(() => base32Decode('MZXW6YT8'), /Invalid base32/);
});

test('base32 round-trips arbitrary bytes', () => {
  const bytes = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff, 0x42, 0x10, 0x00, 0x2a]);
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
});

test('generateTotpSecret gives a fresh, RFC 4226 sized base32 secret', () => {
  const secret = generateTotpSecret();
  assert.equal(secret.length, Math.ceil((TOTP_SECRET_BYTES * 8) / 5));
  assert.match(secret, /^[A-Z2-7]+$/);
  assert.deepEqual(base32Decode(secret), base32Decode(secret.toLowerCase()));
  assert.notEqual(generateTotpSecret(), generateTotpSecret());
  assert.throws(() => generateTotpSecret(8), /at least 16 bytes/);
});

test('totpCode matches the RFC 6238 SHA-1 test vectors', () => {
  // Time (seconds) → the 8-digit code from RFC 6238 Appendix B.
  const vectors: Array<[number, string]> = [
    [59, '94287082'],
    [1_111_111_109, '07081804'],
    [1_111_111_111, '14050471'],
    [1_234_567_890, '89005924'],
    [2_000_000_000, '69279037'],
    [20_000_000_000, '65353130'],
  ];
  for (const [seconds, expected] of vectors) {
    assert.equal(totpCode(RFC_SECRET_B32, { digits: 8 }, seconds * 1000), expected, `T=${seconds}`);
    // Six digits is simply the same counter modulo 10^6 (the tail of the vector).
    assert.equal(totpCode(RFC_SECRET_B32, undefined, seconds * 1000), expected.slice(-TOTP_DIGITS));
  }
});

test('the default code is a zero-padded 6-digit HMAC-SHA1 code', () => {
  const code = totpCode(RFC_SECRET_B32, undefined, 1_111_111_109_000);
  assert.match(code, /^\d{6}$/);
  assert.equal(code, '081804'); // tail of the RFC vector 07081804
});

test('totpCode accepts a decoded key buffer just like the base32 string', () => {
  const now = 1_700_000_000_000;
  assert.equal(totpCode(base32Decode(RFC_SECRET_B32), undefined, now), totpCode(RFC_SECRET_B32, undefined, now));
});

test('verifyTotp accepts the current step and ±1 neighbour, and nothing further', () => {
  const step = TOTP_PERIOD_SECONDS * 1000;
  const now = 1_700_000_000_000;
  const stepStart = Math.floor(now / step) * step;
  assert.equal(TOTP_WINDOW, 1);
  for (const delta of [-1, 0, 1]) {
    const code = totpCode(RFC_SECRET_B32, undefined, stepStart + delta * step);
    assert.equal(verifyTotp(code, RFC_SECRET_B32, {}, now), true, `delta ${delta}`);
  }
  for (const delta of [-2, 2]) {
    const code = totpCode(RFC_SECRET_B32, undefined, stepStart + delta * step);
    assert.equal(verifyTotp(code, RFC_SECRET_B32, {}, now), false, `delta ${delta}`);
  }
});

test('verifyTotp rejects wrong, malformed and replayed-shaped codes', () => {
  const now = 1_700_000_000_000;
  const valid = totpCode(RFC_SECRET_B32, undefined, now);
  assert.equal(verifyTotp(valid.trim(), RFC_SECRET_B32, {}, now), true);
  assert.equal(verifyTotp('000000', RFC_SECRET_B32, {}, now), valid === '000000');
  assert.equal(verifyTotp(valid.slice(0, 5), RFC_SECRET_B32, {}, now), false);
  assert.equal(verifyTotp('abcdef', RFC_SECRET_B32, {}, now), false);
  assert.equal(verifyTotp('12 34', RFC_SECRET_B32, {}, now), false);
  assert.equal(verifyTotp(null as unknown as string, RFC_SECRET_B32, {}, now), false);
  assert.equal(verifyTotp(valid, 'NOT!BASE32', {}, now), false);
  assert.equal(verifyTotp(valid, '', {}, now), false);
});

test('verifyTotp honours a custom window', () => {
  const step = TOTP_PERIOD_SECONDS * 1000;
  const now = 1_700_000_000_000;
  const stepStart = Math.floor(now / step) * step;
  const twoStepsOld = totpCode(RFC_SECRET_B32, undefined, stepStart - 2 * step);
  assert.equal(verifyTotp(twoStepsOld, RFC_SECRET_B32, { window: 0 }, now), false);
  assert.equal(verifyTotp(twoStepsOld, RFC_SECRET_B32, { window: 2 }, now), true);
});

test('matchTotpStep returns the matched step and rejects a replayed lastStep', async () => {
  const { matchTotpStep } = await import('./totp');
  const step = TOTP_PERIOD_SECONDS * 1000;
  const now = 1_700_000_000_000;
  const currentStep = Math.floor(now / step);
  const code = totpCode(RFC_SECRET_B32, undefined, now);
  const matched = matchTotpStep(code, RFC_SECRET_B32, {}, now);
  assert.equal(matched, currentStep);
  assert.equal(matchTotpStep(code, RFC_SECRET_B32, { lastStep: matched }, now), null);
  assert.equal(verifyTotp(code, RFC_SECRET_B32, { lastStep: matched }, now), false);
  // A newer step still passes even when an older step was already spent.
  const next = totpCode(RFC_SECRET_B32, undefined, now + step);
  assert.equal(matchTotpStep(next, RFC_SECRET_B32, { lastStep: matched }, now), currentStep + 1);
});

test('verifyTotp compares codes with a timing-safe, length-checked function', () => {
  // Leading zeroes must survive the comparison (RFC vector 07081804 has two).
  const now = 1_111_111_109_000;
  assert.equal(totpCode(RFC_SECRET_B32, { digits: 8 }, now), '07081804');
  assert.equal(verifyTotp('07081804', RFC_SECRET_B32, { digits: 8, window: 0 }, now), true);
  assert.equal(verifyTotp('7081804', RFC_SECRET_B32, { digits: 8, window: 0 }, now), false);
});

test('buildOtpauthUri produces a scannable provisioning URI', () => {
  const secret = 'JBSWY3DPEHPK3PXP';
  const uri = buildOtpauthUri(secret, { issuer: 'Radio Kanzhe', accountName: 'a@example.test' });
  assert.ok(uri.startsWith('otpauth://totp/'));
  const [base, queryString] = uri.split('?');
  assert.equal(base, 'otpauth://totp/Radio%20Kanzhe%3Aa%40example.test');
  const params = new URLSearchParams(queryString);
  assert.equal(params.get('secret'), secret);
  assert.equal(params.get('issuer'), 'Radio Kanzhe');
  assert.equal(params.get('algorithm'), 'SHA1');
  assert.equal(params.get('digits'), '6');
  assert.equal(params.get('period'), '30');
});

test('TOTP digit counts are bounded to interoperable 1–9 digit codes', () => {
  assert.equal(totpCode(RFC_SECRET_B32, { digits: 9 }, 59_000).length, 9);
  assert.throws(() => totpCode(RFC_SECRET_B32, { digits: 10 }, 59_000), /between 1 and 9/);
  assert.throws(() => buildOtpauthUri(RFC_SECRET_B32, { digits: 10 }), /between 1 and 9/);
  assert.equal(verifyTotp('1234567890', RFC_SECRET_B32, { digits: 10 }, 59_000), false);
});

test('buildOtpauthUri reflects non-default options and has safe defaults', () => {
  const uri = buildOtpauthUri('jbswy3dpehpk3pxp', { algorithm: 'SHA256', digits: 8, periodSeconds: 60 });
  const params = new URLSearchParams(uri.split('?')[1]);
  assert.equal(params.get('secret'), 'JBSWY3DPEHPK3PXP');
  assert.equal(params.get('algorithm'), 'SHA256');
  assert.equal(params.get('digits'), '8');
  assert.equal(params.get('period'), '60');
  assert.ok(uri.includes('otpauth://totp/Radio%20Kanzhe%3Aaccount'));
});
