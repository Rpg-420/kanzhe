import { expect, test } from '@playwright/test';

/**
 * Quick-win smoke tests: the home page renders, the command palette opens and
 * navigates, and the search box asks the API for suggestions while typing.
 *
 * The suite needs no database: the home page already handles a missing API, and
 * the search test fulfils `/tracks?q=` with a route stub. In dev, Next compiles
 * routes on first request; warming `/room` first keeps Fast Refresh from
 * aborting the client navigation under test.
 */

test.beforeAll(async ({ request }) => {
  await request.get('/room');
});

test('home renders and the command palette navigates', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/جامیو موزیک|Jamio Music/);
  await page.waitForLoadState('networkidle');

  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: /پالت فرمان|Command palette/ });
  await expect(dialog).toBeVisible();

  // "room" matches the page's href even when the Persian label is shown.
  await dialog.getByRole('combobox').fill('room');
  await dialog.getByRole('option', { name: /اتاق گوش‌دادن|Listening room/ }).click();

  await expect(page).toHaveURL(/\/room$/);
});

test('search box offers live suggestions and plays one', async ({ page }) => {
  await page.route(/\/api\/v1\/tracks\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('q')) {
      await route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: {
          tracks: [
            {
              id: 'e2e-track',
              slug: 'e2e-track',
              title: 'آهنگ آزمایشی',
              artistName: 'هنرمند آزمایشی',
              albumTitle: null,
              coverUrl: null,
              streamUrl: 'http://localhost:4001/api/v1/stream/e2e-track',
              duration: 185,
              qualityBitrate: 320,
              source: 'LOCAL',
              sourceId: null,
              isFeatured: false,
              artistId: null,
            },
          ],
        },
      });
      return;
    }
    await route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { tracks: [] } });
  });

  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const search = page.getByRole('combobox', { name: /جست‌وجو|Search/ }).first();
  await search.fill('آزمایشی');

  const option = page.getByRole('option', { name: /آهنگ آزمایشی/ });
  await expect(option).toBeVisible();
  await option.click();

  // The menu closes and the home now-playing bar takes the track.
  await expect(option).toBeHidden();
  const nowPlaying = page.getByRole('region', { name: /در حال پخش|Now playing/ });
  await expect(nowPlaying.getByText('آهنگ آزمایشی')).toBeVisible();
});
