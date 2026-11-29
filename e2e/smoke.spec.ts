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
  // The shell renders the brand h1 on desktop and the studio tagline h1 on
  // narrow viewports, so match either rather than one exact string.
  await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(/جامیو موزیک|Jamio Music|استودیو و پخش زنده موسیقی/);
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

test('playlist page renders a public playlist from the API', async ({ page }) => {
  await page.route(/\/api\/v1\/playlists\/pl-e2e$/, async (route) => {
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        playlist: {
          id: 'pl-e2e',
          title: 'پلی‌لیست آزمایشی',
          description: 'توضیح آزمایشی',
          isPublic: true,
          role: null,
          canEdit: false,
          canManage: false,
          owner: { id: 'owner-e2e', displayName: 'مالک آزمایشی' },
          members: [],
          items: [
            {
              id: 'item-e2e',
              position: 0,
              track: {
                id: 'track-e2e',
                slug: 'track-e2e',
                title: 'آهنگ آزمایشی',
                artistName: 'هنرمند آزمایشی',
                albumTitle: null,
                coverUrl: null,
                streamUrl: 'http://localhost:4001/api/v1/stream/track-e2e',
                duration: 185,
                qualityBitrate: 320,
                source: 'LOCAL',
                sourceId: null,
                isFeatured: false,
                artistId: null,
              },
            },
          ],
        },
      },
    });
  });

  await page.goto('/playlist/pl-e2e');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('پلی‌لیست آزمایشی');
  await expect(page.getByText('آهنگ آزمایشی')).toBeVisible();
  await expect(page.getByRole('link', { name: 'مالک آزمایشی' })).toHaveAttribute('href', '/u/owner-e2e');
});
