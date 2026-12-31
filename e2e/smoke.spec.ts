import { expect, test } from '@playwright/test';
import { accountButtonName } from './helpers';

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
  // Triples the 30 s test timeout: the first client navigation makes the dev
  // server compile /room (~6 s measured) and the suite runs in parallel workers.
  test.slow();
  await page.goto('/');
  // Wait for the hydrated shell controls rather than relying on a home hero heading.
  const searchBox = page.getByRole('searchbox', { name: 'جست‌وجو' });
  await expect(searchBox).toBeVisible();
  await expect(page.getByRole('button', { name: accountButtonName }).first()).toBeVisible();

  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: /پالت فرمان|Command palette/ });
  await expect(dialog).toBeVisible();

  // '/room' matches the page's href and nothing a track search would return,
  // so the option list cannot shift under the click while suggestions arrive.
  await dialog.getByRole('combobox').fill('/room');
  await dialog.getByRole('option', { name: /اتاق گوش‌دادن|Listening room/ }).click();

  // The dev server compiles /room on first hit; under parallel workers that can
  // take longer than the default 5s.
  await expect(page).toHaveURL(/\/room$/, { timeout: 60_000 });
});

test('home search returns a result and selects it in the player', async ({ page }) => {
  const track = { id: 'e2e-track', slug: 'e2e-track', title: 'آهنگ آزمایشی', artistName: 'هنرمند آزمایشی',
    streamUrl: '/api/v1/stream/e2e-track', duration: 185, qualityBitrate: 320, source: 'LOCAL' };
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const hit = url.pathname === '/api/v1/tracks' && url.searchParams.get('q') === 'آزمایشی';
    await route.fulfill({ json: { tracks: hit ? [track] : [], artists: [], playlists: [] } });
  });
  await page.goto('/');
  await expect(page.locator('#viewRoot h1')).toBeVisible();
  await page.getByRole('searchbox', { name: 'جست‌وجو' }).fill('آزمایشی');
  const play = page.getByRole('button', { name: `پخش ${track.title}`, exact: true });
  await expect(play).toBeVisible();
  await play.click();
  await expect(page.locator('footer.player')).toContainText(track.title);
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
