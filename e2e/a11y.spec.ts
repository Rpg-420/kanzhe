import { expect, test } from '@playwright/test';

/**
 * Accessibility contracts that the V5/V8 remediation established.
 * Structural on purpose: no external service is needed, so the spec runs in
 * the default Chromium project alongside the smoke suite.
 */

test.describe('landmarks and skip link', () => {
  for (const route of ['/', '/archive', '/radio', '/library']) {
    test(`${route} has a single top-level main and a working skip link`, async ({ page }) => {
      await page.goto(route);
      await expect(page.locator('main')).toHaveCount(1);
      await expect(page.locator('main')).toHaveAttribute('id', 'stage');

      await page.keyboard.press('Tab');
      const skip = page.locator('.skip-link');
      await expect(skip).toBeFocused();
      await expect(skip).toHaveAttribute('href', '#stage');
      await page.keyboard.press('Enter');
      await expect(page.locator('#stage')).toBeFocused();
    });
  }
});

test.describe('login dialog keyboard contract', () => {
  test('traps focus, closes on Escape and restores focus to the opener', async ({ page }) => {
    await page.goto('/');
    const opener = page.getByRole('button', { name: /ورود|Sign in/i }).first();
    await opener.click();
    const dialog = page.locator('#authDialog');
    await expect(dialog).toBeVisible();

    await expect.poll(() => page.evaluate(() => {
      const d = document.querySelector('#authDialog');
      return !!d && d.contains(document.activeElement);
    })).toBe(true);

    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => {
        const d = document.querySelector('#authDialog');
        return !!d && d.contains(document.activeElement);
      })).toBe(true);
    }
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Shift+Tab');
      expect(await page.evaluate(() => {
        const d = document.querySelector('#authDialog');
        return !!d && d.contains(document.activeElement);
      })).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test('opens and closes on a mobile viewport without horizontal overflow', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'fa-IR', hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: /ورود|Sign in/i }).first().click();
    const dialog = page.locator('#authDialog');
    await expect(dialog).toBeVisible();
    expect(await page.evaluate(() => {
      const d = document.querySelector('#authDialog');
      return !!d && d.contains(document.activeElement);
    })).toBe(true);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
    expect(overflow).toBe(false);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await ctx.close();
  });
});
