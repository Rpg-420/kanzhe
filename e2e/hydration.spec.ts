import { test, expect } from '@playwright/test';
import { openAuth } from './helpers';

/**
 * The home page must actually HYDRATE.
 *
 * Every other suite either stubs the API or only reads server HTML, and the
 * failure mode is silent: the server output looks perfect, the Suspense fallback
 * stays on screen, and every control is dead because React never attached. This
 * spec is deliberately DOM-only (no database, no API contract) so it can run in
 * the default suite and still catch a broken client bundle.
 */
test('the home page hydrates and the login form is handled by React', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // This suite runs without an API, so every catalogue call is refused. That
    // is expected here; only real script/hydration errors matter.
    if (/ERR_CONNECTION_REFUSED|Failed to load resource|ERR_FAILED/i.test(text)) return;
    problems.push(`console: ${text}`);
  });

  await page.goto('/', { waitUntil: 'load' });

  // 1) React marked the tree it owns.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const main = document.querySelector('main');
          return !!main && Object.keys(main).some((key) => key.startsWith('__react'));
        }),
      { timeout: 30_000, message: 'the home page never hydrated (no React marker on <main>)' },
    )
    .toBe(true);

  // 2) A real handler runs: the theme picker writes data-theme.
  await page.getByRole('button', { name: 'ظاهر و رنگ' }).click();
  await page.getByRole('button', { name: 'OLED' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'oled');

  // 3) The login form is intercepted by React, so the password stays out of the
  //    URL. `method="post"` keeps an un-hydrated click from leaking it too.
  //    The dialog is opened from the header's account button, exactly as a
  //    visitor would; it is not on the page until then.
  await openAuth(page);
  const loginForm = page.locator('#authModal');
  await loginForm.locator('#authContactInput').fill('hydration@example.test');
  await loginForm.locator('#authPwInput').fill('do-not-leak-me');
  await page.route('**/api/v1/auth/login', (route) => route.fulfill({ status: 401, json: { error: 'fixture rejected' } }));
  const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/v1/auth/login'));
  await loginForm.locator('button[type=submit].auth-submit').click();
  await posted;
  expect(page.url(), 'the password reached the URL: the form submitted natively').not.toContain('do-not-leak-me');

  expect(problems, `browser reported:\n${problems.join('\n')}`).toEqual([]);
});
