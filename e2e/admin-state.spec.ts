import { test, expect } from '@playwright/test';

async function admin(page: import('@playwright/test').Page) {
  await page.addInitScript(() => localStorage.setItem('jm_token', 'fixture-admin'));
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const payload = path === '/api/v1/auth/me'
      ? { user: { id: 'admin', role: 'superadmin', totpEnabled: true } }
      : path === '/api/v1/admin/acl'
        ? { mine: { config: ['read', 'write'], tracks: ['read', 'write'], jobs: ['read', 'write'], keys: ['read', 'write'] } }
        : {};
    await route.fulfill({ json: payload });
  });
}

test('settings cannot mutate configuration whose hydration failed', async ({ page }) => {
  await admin(page);
  const writes: string[] = [];
  await page.route('**/api/v1/config', async (route) => route.fulfill({ status: 503, json: { error: 'fixture unavailable' } }));
  await page.route('**/api/v1/admin/config/announcement', async (route) => {
    writes.push(route.request().method());
    await route.fulfill({ json: {} });
  });
  await page.goto('/admin/settings');
  const text = page.getByRole('textbox', { name: 'متن', exact: true });
  await expect(text).toBeVisible();
  await expect(text).toBeDisabled();
  const hosts = page.locator('textarea[name="mediaHosts"]');
  await expect(hosts).toBeVisible();
  await expect(hosts).toBeDisabled();
  expect(writes).toEqual([]);
});

test('failed job creation retains typed input', async ({ page }) => {
  await admin(page);
  await page.route('**/api/v1/admin/jobs', async (route) => route.fulfill(route.request().method() === 'GET'
    ? { json: { jobs: [] } }
    : { status: 422, json: { error: 'fixture rejected' } }));
  await page.goto('/admin/jobs');
  const input = page.locator('input[name="name"]');
  await expect(input).toBeVisible();
  await input.fill('preserve this draft');
  await page.locator('input[name="key"]').fill('fixture-source');
  await page.locator('form').filter({ has: input }).getByRole('button').click();
  await expect(page.locator('.adm-toast[role="alert"]')).toContainText('fixture rejected');
  await expect(input).toHaveValue('preserve this draft');
});
