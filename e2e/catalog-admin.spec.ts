import { expect, test } from '@playwright/test';

const SAMPLE_TRACK = {
  id: 'e2e-track-1',
  title: 'شب آفتابی',
  artistName: 'شجریان',
  albumTitle: 'آلبوم نمونه',
  genre: 'سنتی',
  releaseYear: 1403,
  trackNumber: 1,
  discNumber: 1,
  coverUrl: null,
  streamUrl: 'https://cdn.example.test/sample.mp3',
  duration: 210,
  qualityBitrate: 320,
};

test('/archive renders faceted genres and tracks from API', async ({ page }) => {
  await page.route(/\/api\/v1\/archive/, async (route) => {
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        tracks: [SAMPLE_TRACK],
        total: 1,
        facets: {
          genres: [{ genre: 'سنتی', count: 1 }],
          years: [{ year: 1403, count: 1 }],
          sources: [{ source: 'tehranmusic', count: 1 }],
        },
      },
    });
  });
  await page.goto('/archive');
  await expect(page.getByText('شب آفتابی')).toBeVisible();
  await expect(page.getByText('سنتی').first()).toBeVisible();
});

test('/albums and /album render album catalog and track ordering', async ({ page }) => {
  await page.route(/\/api\/v1\/albums(\?|$)/, async (route) => {
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        albums: [
          {
            albumTitle: 'آلبوم نمونه',
            artistName: 'شجریان',
            artistSlug: 'shajarian',
            coverUrl: null,
            trackCount: 1,
            totalDuration: 210,
            tracks: [SAMPLE_TRACK],
          },
        ],
        total: 1,
      },
    });
  });
  await page.route(/\/api\/v1\/albums\/detail/, async (route) => {
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        album: {
          albumTitle: 'آلبوم نمونه',
          artistName: 'شجریان',
          artistId: null,
          coverUrl: null,
          releaseYear: null,
          genre: null,
          trackCount: 1,
          totalDuration: 210,
        },
        tracks: [SAMPLE_TRACK],
      },
    });
  });

  await page.goto('/albums');
  await expect(page.getByText('آلبوم نمونه')).toBeVisible();

  await page.goto('/album?artist=' + encodeURIComponent('شجریان') + '&title=' + encodeURIComponent('آلبوم نمونه'));
  await expect(page.getByRole('heading', { level: 1 })).toContainText('آلبوم نمونه');
  await expect(page.getByText('شب آفتابی')).toBeVisible();
});

test('/admin/comments and /admin/rooms render for superadmin', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('jm_token', 'e2e-admin-token'));
  await page.route(/\/api\/v1\//, async (route) => {
    const url = new URL(route.request().url());
    const map: Record<string, unknown> = {
      '/api/v1/auth/me': { user: { id: 'admin-1', displayName: 'مدیر', email: 'admin@example.test', role: 'superadmin', totpEnabled: true } },
      '/api/v1/admin/acl': { mine: { config: ['read', 'write'], tracks: ['read', 'write'], audit: ['read'], users: ['read'], moderation: ['read', 'write'] } },
      '/api/v1/admin/comments': {
        comments: [{ id: 'c1', body: 'عالی بود', createdAt: new Date().toISOString(), user: { id: 'u1', displayName: 'شنونده' }, track: { id: 't1', title: 'شب آفتابی', artistName: 'شجریان' } }],
        total: 1,
      },
      '/api/v1/admin/rooms': {
        rooms: [{ id: 'r1', code: 'JM-101', title: 'اتاق شبانه', host: { id: 'u1', displayName: 'میزبان' }, memberCount: 3, onlineCount: 2, queueCount: 2, messageCount: 5, createdAt: new Date().toISOString() }],
      },
    };
    const payload = map[url.pathname];
    if (payload) {
      await route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: payload });
      return;
    }
    await route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: {} });
  });

  await page.goto('/admin/comments');
  await expect(page.getByText('عالی بود')).toBeVisible();

  await page.goto('/admin/rooms');
  await expect(page.getByText('اتاق شبانه')).toBeVisible();
});

test('/radio/[id] renders personal user radio station', async ({ page }) => {
  await page.route(/\/api\/v1\/users\/e2e-dj\/radio/, async (route) => {
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        user: { id: 'e2e-dj', displayName: 'دی‌جی شب', showActivity: true },
        nowPlaying: { ...SAMPLE_TRACK, playedAt: new Date().toISOString(), isLive: true },
        recentTracks: [SAMPLE_TRACK],
      },
    });
  });

  await page.goto('/radio/e2e-dj');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('رادیو دی‌جی شب');
  await expect(page.getByText('شب آفتابی').first()).toBeVisible();
});

test('/admin/branding renders White-Label CMS controls for superadmin', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('jm_token', 'e2e-admin-token'));
  await page.route(/\/api\/v1\//, async (route) => {
    const url = new URL(route.request().url());
    const map: Record<string, unknown> = {
      '/api/v1/auth/me': { user: { id: 'admin-1', displayName: 'مدیر', email: 'admin@example.test', role: 'superadmin', totpEnabled: true } },
      '/api/v1/admin/acl': { mine: { config: ['read', 'write'] } },
      '/api/v1/admin/branding': {
        branding: {
          brandName: 'جامیو موزیک',
          tagline: 'پلیر موزیک فارسی',
          description: 'توضیحات',
          logoLightUrl: '/icon.svg',
          logoDarkUrl: '/icon.svg',
          faviconUrl: '/icon.svg',
          accentColor: '#1db9a3',
          secondaryColor: '#e8a33d',
          heroTitle: 'موسیقی واقعی',
          heroSubtitle: 'آرشیو شخصی',
          footerText: 'متن فوتر',
          seoKeywords: 'موزیک',
          socialLinks: { telegram: '', instagram: '', github: '', website: '' },
        },
      },
    };
    const payload = map[url.pathname];
    await route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: payload ?? {} });
  });

  await page.goto('/admin/branding');
  await expect(page.getByText('هویت بصری و برندینگ (White-Label)')).toBeVisible();
  await expect(page.getByRole('button', { name: /ذخیره و اعمال آنی/ })).toBeVisible();
});
