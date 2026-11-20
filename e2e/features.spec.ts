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
  await page.getByRole('textbox', { name: /جستجو|Search/ }).fill('همایون شجر یان');
  await expect(page.getByRole('button', { name: /همایون شجریان/ })).toBeVisible();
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
  await expect(page.getByRole('button', { name: /❤\s*3/ })).toBeVisible();
});
