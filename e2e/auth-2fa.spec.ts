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

/** RFC 4648 base32 → bytes (manual authenticator enrollment key). */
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
function totpCode(secret: string, counter = Math.floor(Date.now() / 30_000)): string {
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

test('a 2FA account signs in through the two-step form', async ({ page }) => {
  test.setTimeout(90_000);
  const username = `e2e2fa${Date.now()}`;
  const email = `${username}@example.test`;
  const password = 'E2eSecret!2026';
  const modal = page.locator('#authModal');
  const submit = modal.locator('button[type=submit]');
  const account = page.locator('header a[href="/profile"]');

  await page.goto('/');
  await openAuth(page);
  await modal.getByRole('tab', { name: 'عضویت جدید' }).click();
  await modal.locator('#authNameInput').fill('E2E 2FA');
  await modal.locator('#authUsernameInput').fill(username);
  await modal.locator('#authContactInput').fill(email);
  await modal.locator('#authPwInput').fill(password);
  await submit.click();
  await expect(account).toContainText(`@${username}`);

  // Enroll this throwaway account using the same manual setup UI as an authenticator.
  await page.goto('/profile/security');
  const card = page.locator('section[aria-labelledby="sec-totp-title"]');
  await card.getByRole('button', { name: /فعال کردن رمز دو مرحله‌ای|Enable two-factor authentication/ }).click();
  const key = await card.locator('code').filter({ hasText: /^[A-Z2-7]+=*$/ }).innerText();
  const enrolledStep = Math.floor(Date.now() / 30_000);
  await card.locator('input[autocomplete="one-time-code"]').fill(totpCode(key, enrolledStep));
  await card.locator('button[type=submit]').click();
  await expect(card.locator('.sec-status.is-on')).toBeVisible();
  await page.locator('header').getByRole('button', { name: 'خروج از حساب' }).click();
  await expect(account).toBeHidden();
  await page.goto('/');
  await openAuth(page);
  await modal.locator('#authContactInput').fill(email);
  await modal.locator('#authPwInput').fill(password);
  const challenge = page.waitForResponse(r => r.url() === `${API}/api/v1/auth/login` && r.request().method() === 'POST');
  await submit.click();
  const passwordOnly = await challenge;
  expect(passwordOnly.status()).toBe(401);
  expect((await passwordOnly.json()).totpRequired).toBe(true);
  const codeInput = modal.locator('#authTotpInput');
  await expect(codeInput).toBeVisible({ timeout: 15_000 });
  await expect(account).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('jm_token') === null)).toBe(true);

  // Enrollment consumed its step; wait for a fresh real clock step.
  await expect.poll(() => Math.floor(Date.now() / 30_000), { timeout: 35_000 }).toBeGreaterThan(enrolledStep);
  await codeInput.fill(totpCode(key));
  await submit.click();
  await expect(modal).toBeHidden({ timeout: 15_000 });
  expect(await page.evaluate(() => Boolean(localStorage.getItem('jm_token')))).toBe(true);
  await expect(account).toContainText(`@${username}`);
  await page.reload();
  await expect(account).toContainText(`@${username}`);
});
