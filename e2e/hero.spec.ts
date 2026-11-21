import { expect, test } from '@playwright/test';

/**
 * Hero-flow coverage for the behaviours most often regressed. These tests stub
 * the few API calls they need, so they run alongside the smoke suite without a
 * database. A live-stack variant lives in `live.spec.ts`.
 */

test('locale choice persists across a reload', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('jm_locale', 'en'); } catch { /* storage blocked */ }
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', /^en/);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', /^en/);
});

test('anonymous visitors cannot see admin screens', async ({ page }) => {
  await page.goto('/admin/tracks');
  // The route renders a gate, not the track editor.
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: /ذخیره|Save/ })).toHaveCount(0);
});

test('the player audio element survives client-side navigation', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const before = page.locator('audio').first();
  await expect(before).toHaveCount(1);
  await before.evaluate((el) => { (el as HTMLAudioElement & { __e2e?: string }).__e2e = 'kept'; });

  await page.getByRole('button', { name: /پالت فرمان|Command palette/ }).click();
  const dialog = page.getByRole('dialog', { name: /پالت فرمان|Command palette/ });
  await dialog.getByRole('combobox').fill('room');
  await dialog.getByRole('option', { name: /اتاق گوش.?دادن|Listening room/ }).click();
  await expect(page).toHaveURL(/\/room$/);

  const after = page.locator('audio').first();
  await expect(after).toHaveCount(1);
  await expect(after).toHaveJSProperty('__e2e', 'kept');
});

// Requires the offline-pin feature (tracked in ROADMAP Phase 5); the API and UI
// are not wired yet, so keep this as a documented placeholder, not a red test.
test.skip('offline pin plays from cache with a Range 206 seek', async () => {
  // TODO: implement filesystem pinning in apps/mobile + the web SW, then assert
  // a pinned track plays after going offline and that /stream answers 206.
});
