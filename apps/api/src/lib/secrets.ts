/**
 * Encryption at rest for the few values the server must be able to *use*, not
 * merely verify: TOTP shared secrets, webhook signing secrets, and the
 * operator's OAuth client secrets / bot token in the `Config` table. Those rows
 * are exactly what a leaked database dump — or a stray `pg_dump` backup copy —
 * hands over in the clear.
 *
 * AES-256-GCM, key derived from `KANZHE_SECRET_KEY` (any high-entropy string;
 * `openssl rand -base64 32`). Reads are deliberately forgiving: anything that
 * is not an `enc:v1:` envelope is returned unchanged, so an install without a
 * key — and every row written before one existed — keeps working exactly as
 * before. Writes are where behaviour changes: with a key configured,
 * `sealSecret()` stores ciphertext, and `scripts/seal-secrets.ts` re-seals the
 * rows that predate it.
 *
 * Rotation: a new key cannot read old rows, so rotate by keeping the old value
 * to decrypt-on-read, or re-seal everything while the old key is still set.
 */
import crypto from 'node:crypto';

/** Marks a stored value as ciphertext; the version tag allows a format change. */
export const SEAL_PREFIX = 'enc:v1:';

const KEY_DOMAIN = 'kanzhe-secrets-at-rest:v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Raised when an `enc:v1:` row is read while `KANZHE_SECRET_KEY` is unset. */
export class SecretsKeyMissingError extends Error {
  constructor(message = 'KANZHE_SECRET_KEY is required to read encrypted secrets') {
    super(message);
    this.name = 'SecretsKeyMissingError';
  }
}

/** Raised when a sealed value is malformed or fails its GCM tag check. */
export class SecretEnvelopeError extends Error {
  constructor(message = 'secret envelope is malformed or failed authentication') {
    super(message);
    this.name = 'SecretEnvelopeError';
  }
}

function keyMaterial(env: NodeJS.ProcessEnv = process.env): string {
  return (env.KANZHE_SECRET_KEY ?? '').trim();
}

/** True when a key is configured, i.e. new secrets are stored encrypted. */
export function secretsAtRestEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return keyMaterial(env).length > 0;
}

/** Derives the 32-byte AES key, or `null` when no key material is configured. */
export function secretsKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const material = keyMaterial(env);
  if (!material) return null;
  // The domain prefix keeps this key from ever being the same bytes as the raw
  // material another feature might use; sha256 is enough because the material
  // is required to be high-entropy (a passphrase would need a KDF).
  return crypto.createHash('sha256').update(`${KEY_DOMAIN}|${material}`).digest();
}

export function isSealed(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(SEAL_PREFIX);
}

/**
 * Encrypts a secret for storage. Empty input and already-sealed input pass
 * through, and with no key configured this is a no-op — so a self-hoster who
 * never sets the key sees byte-identical behaviour to before this module.
 */
export function sealSecret(plain: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const value = String(plain ?? '');
  if (!value || isSealed(value)) return value;
  const key = secretsKey(env);
  if (!key) return value;
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return SEAL_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

/**
 * Decrypts a stored secret. Plaintext values (pre-key rows, or the no-key
 * install) are returned as-is. Throws `SecretsKeyMissingError` rather than
 * treating ciphertext as a secret, and `SecretEnvelopeError` on tampering — a
 * wrong value must never silently sign a webhook or accept a TOTP code.
 */
export function openSecret(stored: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const value = String(stored ?? '');
  if (!isSealed(value)) return value;
  const key = secretsKey(env);
  if (!key) throw new SecretsKeyMissingError();
  const raw = Buffer.from(value.slice(SEAL_PREFIX.length), 'base64url');
  if (raw.length <= IV_BYTES + TAG_BYTES) throw new SecretEnvelopeError();
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    // Never echo the stored value: it is either a secret or a key-mismatch.
    throw new SecretEnvelopeError();
  }
}

/** `openSecret` that yields `null` instead of throwing (for optional/legacy reads). */
export function openSecretSafe(stored: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    return openSecret(stored, env);
  } catch {
    return null;
  }
}
