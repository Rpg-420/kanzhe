import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import { openAuth } from './helpers';

/**
 * End-to-end 2FA sign-in against a REAL stack (API + built web, no route stubs).
 *
 * Selected only in live mode: `E2E_LIVE=1 E2E_WEB_URL=… E2E_API_URL=…`. The web
 * app must have been built against the same API origin (NEXT_PUBLIC_API_URL).
 *
 * It is the regression guard for the gap this spec was written for: the server
 * enforced a second factor that no client could satisfy, so enabling TOTP locked
 * the account out of every surface.
 */
const API = (process.env.E2E_API_URL ?? 'http://127.0.0.1:4999').replace(/\/$/, '');

/** RFC 4648 base32 → bytes (the secret Prisma stores is plain base32). */
function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of input.toUpperCase().replace(/=+$/, '')) {
    const index = alphabet.indexOf(char);
    if (index < 0) continue;
    bits += index.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP, SHA-1 / 30s / 6 digits — the parameters apps/api/src/totp.ts uses. */
function totpCode(secret: string): string {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buffer.writeUInt32BE(counter >>> 0, 4);
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(binary % 1_000_000).padStart(6, '0');
}

test('a 2FA account signs in through the two-step form', async ({ page, request }) => {
  const stamp = Date.now();
  const email = `e2e2fa_${stamp}@example.test`;
  const username = `e2e2fa${stamp}`;
  const password = 'E2eSecret!2026';

  const registered = await request.post(`${API}/api/v1/auth/register`, {
    data: { email, password, displayName: 'E2E 2FA', username },
  });
  expect(registered.ok(), `register failed: ${registered.status()}`).toBeTruthy();
  const { token } = (await registered.json()) as { token: string };
  const auth = { authorization: `Bearer ${token}` };

  const setup = await request.post(`${API}/api/v1/me/totp/setup`, { headers: auth, data: {} });
  expect(setup.ok()).toBeTruthy();
  const { secret } = (await setup.json()) as { secret: string };
  const confirmed = await request.post(`${API}/api/v1/me/totp/confirm`, {
    headers: auth,
    data: { code: totpCode(secret) },
  });
  const enrolledStep = Math.floor(Date.now() / 30_000);
  expect(confirmed.ok()).toBeTruthy();

  // The password alone must not be enough any more (server side).
  const passwordOnly = await request.post(`${API}/api/v1/auth/login`, { data: { email, password } });
  expect(passwordOnly.status()).toBe(401);
  expect(((await passwordOnly.json()) as { totpRequired?: boolean }).totpRequired).toBe(true);

  await page.goto('/');

  // Step 1 — email + password, in the dialog the header button opens.
  await openAuth(page);
  const section = page.locator('#auth-heading').locator('xpath=ancestor::section');
  const loginForm = section.locator('form').first();
  await loginForm.locator('input[name=email]').fill(email);
  await loginForm.locator('input[name=password]').fill(password);
  await loginForm.locator('button').first().click();

  // Step 2 — the card swaps to the code prompt instead of failing.
  const codeInput = page.locator('input[name=totpCode]');
  await expect(codeInput, 'the code step never appeared').toBeVisible({ timeout: 15_000 });
  // Enrollment consumed its step; use a fresh real clock step, never weaken replay protection.
  await expect.poll(() => Math.floor(Date.now() / 30_000), { timeout: 35_000 }).toBeGreaterThan(enrolledStep);
  await codeInput.fill(totpCode(secret));
  await codeInput.locator('xpath=ancestor::form').locator('button').first().click();

  // Signed in: the auth card is gone and a session token was stored.
  await expect(page.locator('#auth-heading'), 'still signed out after the code').toHaveCount(0, { timeout: 15_000 });
  expect(await page.evaluate(() => localStorage.getItem('jm_token')), 'no session token stored').toBeTruthy();
});
