import { expect, type Page } from '@playwright/test';

/**
 * The login/register card is not in the DOM until the header's account button
 * opens it, so every auth-flavoured spec has to start here.
 */
/** The signed-out header entry point; covers the current label and older ones. */
export const accountButtonName = /ورود یا حساب کاربری|حساب کاربری و تنظیمات|ورود \/ ساخت حساب|Sign in \/ Sign up|^ورود$|^Sign in$/;

export async function openAuth(page: Page): Promise<void> {
  await page.getByRole('button', { name: accountButtonName }).first().click();
  await expect(page.locator('#authModal')).toBeVisible();
}
