import { expect, type Page } from '@playwright/test';

/**
 * The login/register card is not in the DOM until the header's account button
 * opens it, so every auth-flavoured spec has to start here.
 */
export async function openAuth(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'حساب کاربری و تنظیمات' }).first().click();
  await expect(page.locator('#auth-heading')).toBeVisible();
}
