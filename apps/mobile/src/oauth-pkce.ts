/**
 * Mobile PKCE helper for OAuth login: a random verifier lives in SecureStore
 * until the deep link arrives with a one-time code, which is exchanged for a
 * session token instead of carrying the bearer token in the URL.
 */
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const VERIFIER_KEY = 'jm_oauth_verifier';

function base64Url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    out += alphabet[b0 >> 2];
    out += alphabet[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) out += alphabet[((b1 & 15) << 2) | (b2 >> 6)];
    if (i + 2 < bytes.length) out += alphabet[b2 & 63];
  }
  return out;
}

function base64ToBase64Url(value: string): string {
  return value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createOAuthPkce(): Promise<string> {
  const verifier = base64Url(Crypto.getRandomBytes(32));
  const digest = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    verifier,
    { encoding: Crypto.CryptoEncoding.BASE64 },
  );
  const challenge = base64ToBase64Url(digest);
  await SecureStore.setItemAsync(VERIFIER_KEY, verifier).catch(() => undefined);
  return challenge;
}

export async function consumeOAuthVerifier(): Promise<string | null> {
  try {
    const verifier = await SecureStore.getItemAsync(VERIFIER_KEY);
    await SecureStore.deleteItemAsync(VERIFIER_KEY).catch(() => undefined);
    return verifier;
  } catch {
    return null;
  }
}
