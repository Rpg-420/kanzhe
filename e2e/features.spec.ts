import { expect, test } from '@playwright/test';

/**
 * Feature smoke tests for the newest UI surfaces. Like the other smoke specs
 * they stub the API, so CI does not need Postgres or a seeded archive.
 */

const PLAYLIST = {
  id: 'e2e-list',
  title: 'آهنگهای شبانه',
  description: null,
  isPublic: true,
  role: null,
  canEdit: false,
  canManage: false,
  owner: { id: 'e2e-user', displayName: 'آزمایشگر' },
  members: [],
  items: [],
};

test('a zero-hit search offers the server spelling correction', async ({ page }) => {
  await page.route(/\/api\/v1\/tracks\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('q')) {
      await route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: { tracks: [], suggestion: 'همایون شجریان' },
      });
      return;
    }
    await route.continue();
  });
  await page.goto('/');
  // Search lives in the command palette, not in a standalone home-page input.
  await page.getByRole('button', { name: /پالت فرمان|Command palette/ }).click();
  const dialog = page.getByRole('dialog', { name: /پالت فرمان|Command palette/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox').fill('همایون شجر یان');
  await expect(dialog.getByRole('button', { name: /همایون شجریان/ })).toBeVisible();
});

test('a public playlist shows reaction buttons and counts', async ({ page }) => {
  await page.route(/\/api\/v1\/playlists\/e2e-list(\/reactions)?$/, async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: url.pathname.endsWith('/reactions')
        ? { counts: { heart: 3, fire: 1 }, mine: null }
        : { playlist: PLAYLIST },
    });
  });
  await page.goto('/playlist/e2e-list');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(PLAYLIST.title);
  // Counts are localised to Persian digits by the locale provider.
  const heart = page.getByRole('button', { name: /❤/ });
  await expect(heart).toBeVisible();
  await expect(heart).toContainText('۳');
});
