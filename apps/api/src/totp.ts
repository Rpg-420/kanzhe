/**
 * RFC 6238 TOTP, dependency-free (node:crypto only).
 *
 * Everything here is pure: secrets, base32, the HMAC-SHA1 code and verification
 * are plain functions of their arguments, so the whole protocol is unit-tested
 * without a database or a running server. The DB-backed account routes live in
 * account.ts and only persist the base32 secret this module produces.
 *
 * Defaults follow the interoperable authenticator-app profile:
 *   HMAC-SHA1, 6 digits, 30-second step, T0 = 0, ±1 step verification window.
 */
import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_WINDOW = 1;
/** RFC 4226 §4: a shared secret must be at least 160 bits. */
export const TOTP_SECRET_BYTES = 20;

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';

export interface TotpOptions {
  digits?: number;
  periodSeconds?: number;
  algorithm?: TotpAlgorithm;
}

export interface OtpauthUriOptions extends TotpOptions {
  issuer?: string;
  accountName?: string;
}

function normaliseAlgorithm(value: TotpAlgorithm | undefined): TotpAlgorithm {
  const algorithm = value ?? 'SHA1';
  if (algorithm !== 'SHA1' && algorithm !== 'SHA256' && algorithm !== 'SHA512') {
    throw new Error(`Unsupported TOTP algorithm: ${algorithm}`);
  }
  return algorithm;
}

function normaliseDigits(value: number | undefined): number {
  const digits = value ?? TOTP_DIGITS;
  if (!Number.isInteger(digits) || digits < 1 || digits > 9) throw new Error('TOTP digits must be an integer between 1 and 9');
  return digits;
}

function normalisePeriod(value: number | undefined): number {
  const period = value ?? TOTP_PERIOD_SECONDS;
  if (!Number.isInteger(period) || period < 1) throw new Error('TOTP period must be a positive integer number of seconds');
  return period;
}

/** RFC 4648 base32 (uppercase, no padding), straight from bytes. */
export function base32Encode(buffer: Buffer): string {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return '';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/**
 * Inverse of base32Encode. Accepts lowercase, whitespace, '=' padding and '-'
 * separators so a secret pasted from an authenticator app just works.
 * Throws on any character outside the base32 alphabet.
 */
export function base32Decode(input: string): Buffer {
  const cleaned = String(input ?? '').toUpperCase().replace(/[\s=:-]/g, '');
  if (!cleaned) return Buffer.alloc(0);
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error('Invalid base32 character in TOTP secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** A fresh, random, base32-encoded RFC 4226 compliant shared secret. */
export function generateTotpSecret(bytes = TOTP_SECRET_BYTES): string {
  if (!Number.isInteger(bytes) || bytes < 16) throw new Error('TOTP secret must be at least 16 bytes (128 bits)');
  return base32Encode(crypto.randomBytes(bytes));
}

/** The 8-byte big-endian counter RFC 4226 §5.1 feeds to HMAC. */
function counterBuffer(counter: bigint): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(counter);
  return buf;
}

/**
 * The current one-time code as a zero-padded decimal string.
 * `now` defaults to the current clock but is injectable for deterministic tests.
 */
export function totpCode(secret: string | Buffer, options: TotpOptions = {}, now = Date.now()): string {
  const digits = normaliseDigits(options.digits);
  const period = normalisePeriod(options.periodSeconds);
  const key = typeof secret === 'string' ? base32Decode(secret) : secret;
  if (!Buffer.isBuffer(key) || key.length === 0) throw new Error('TOTP secret must not be empty');

  const step = BigInt(Math.floor(now / (period * 1000)));
  const mac = crypto.createHmac(normaliseAlgorithm(options.algorithm).toLowerCase(), key).update(counterBuffer(step)).digest();

  // RFC 4226 dynamic truncation: low 4 bits of the last byte pick the offset,
  // the high bit of that byte is masked off to keep the result positive.
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;

  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** Length-checked, timing-safe comparison of two decimal code strings. */
function codesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export interface TotpVerifyOptions extends TotpOptions {
  window?: number;
  /**
   * Highest step already spent by this account. A code matching that step or
   * an older one is rejected, so one code cannot be replayed within its
   * validity window.
   */
  lastStep?: number | null;
}

/**
 * Match a submitted code against the secret at the current step and `window`
 * steps either side (±1 by default, i.e. three codes are accepted). Clocks on
 * phones drift; a single-step check would reject a perfectly good code.
 * Returns the matched absolute time step, or null when nothing matched.
 * Invalid input / malformed secrets simply return null.
 */
export function matchTotpStep(
  code: string,
  secret: string | Buffer,
  options: TotpVerifyOptions = {},
  now = Date.now(),
): number | null {
  if (typeof code !== 'string') return null;
  const candidate = code.trim();
  if (!/^\d+$/.test(candidate)) return null;
  const period = normalisePeriod(options.periodSeconds);
  const window = options.window ?? TOTP_WINDOW;
  if (!Number.isInteger(window) || window < 0) return null;
  const stepMs = period * 1000;
  const currentStep = Math.floor(now / stepMs);
  const lastStep = options.lastStep ?? null;
  for (let delta = -window; delta <= window; delta += 1) {
    const step = currentStep + delta;
    if (lastStep !== null && step <= lastStep) continue;
    let expected: string;
    try {
      expected = totpCode(secret, options, step * stepMs);
    } catch {
      return null;
    }
    if (codesEqual(expected, candidate)) return step;
  }
  return null;
}

/**
 * Boolean form of `matchTotpStep`: true for a fresh code inside the window.
 * Passing `options.lastStep` also rejects a reused step.
 */
export function verifyTotp(
  code: string,
  secret: string | Buffer,
  options: TotpVerifyOptions = {},
  now = Date.now(),
): boolean {
  return matchTotpStep(code, secret, options, now) !== null;
}

/**
 * The `otpauth://` provisioning URI an authenticator app scans at enrolment.
 * The secret is the user's own freshly-generated one; no server paths or other
 * credentials are included.
 */
export function buildOtpauthUri(secret: string, options: OtpauthUriOptions = {}): string {
  const issuer = options.issuer ?? 'Kanzhe Radio';
  const accountName = options.accountName ?? 'account';
  const label = `${issuer}:${accountName}`;
  const query = new URLSearchParams({
    secret: secret.toUpperCase(),
    issuer,
    algorithm: normaliseAlgorithm(options.algorithm),
    digits: String(normaliseDigits(options.digits)),
    period: String(normalisePeriod(options.periodSeconds)),
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${query.toString()}`;
}
