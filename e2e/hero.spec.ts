import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Hero-flow coverage for the behaviours most often regressed. These tests stub
 * the few API calls they need, so they run alongside the smoke suite without a
 * database. A live-stack variant lives in `live.spec.ts`.
 */

test('locale choice persists across a reload', async ({ page, context, baseURL }) => {
  // The locale is a COOKIE now, not localStorage: the root layout reads it on the
  // server, so the very first paint is already in the chosen language. Seeding
  // localStorage would only apply after hydration.
  await context.addCookies([{ name: 'jm_locale', value: 'en', url: baseURL! }]);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', /^en/);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', /^en/);
});

test('anonymous visitors cannot see admin screens', async ({ page }) => {
  await page.goto('/admin/tracks');
  // The route renders a gate, not the track editor.
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: /ذخیره|Save/ })).toHaveCount(0);
});

test('the player audio element survives client-side navigation', async ({ page }) => {
  test.slow();
  await page.goto('/');
  // The shell keeps polling the API, so 'networkidle' never settles; the audio
  // element assertion below already waits for what this test needs.
  const before = page.locator('audio').first();
  await expect(before).toHaveCount(1);
  await before.evaluate((el) => { (el as HTMLAudioElement & { __e2e?: string }).__e2e = 'kept'; });

  // Navigate through the current command palette rather than a retired sidebar link.
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: /پالت فرمان|Command palette/ });
  await expect(palette).toBeVisible();
  await palette.getByRole('combobox').fill('/room');
  await palette.getByRole('option', { name: /اتاق گوش‌دادن|Listening room/ }).click();
  // The dev server compiles /room on first hit; under parallel workers that can
  // take longer than the default 5s.
  // The dev server compiles /room on first hit (~6 s measured on this machine)
  // and the suite runs in parallel workers; 60 s keeps that from reading as a
  // navigation bug.
  await expect(page).toHaveURL(/\/room$/, { timeout: 60_000 });

  const after = page.locator('audio').first();
  await expect(after).toHaveCount(1);
  await expect(after).toHaveJSProperty('__e2e', 'kept');
});

test.describe('offline service worker', () => {
  // The default project blocks workers so API route stubs stay deterministic.
  // This test deliberately exercises the real worker and Cache Storage instead.
  test.use({ serviceWorkers: 'allow' });
  // …and it needs a PRODUCTION build: apps/web/app/layout.tsx registers the
  // worker only when NODE_ENV === 'production' and unregisters it otherwise, so
  // against the dev server this can only ever time out waiting for a controller.
  // The live suite serves `next start`; set E2E_PROD_BUILD=1 there.
  test.skip(
    process.env.E2E_PROD_BUILD !== '1',
    'needs a production build (the dev layout unregisters the service worker)',
  );

  test('pinned audio answers an offline Range request with a 206 slice', async ({ page, context }) => {
    const bytes = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);
    const server = createServer((_request, response) => {
      response.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'audio/mpeg',
        'Content-Length': bytes.length,
      });
      response.end(bytes);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const mediaUrl = `http://127.0.0.1:${port}/api/v1/stream/e2e-range`;

    try {
      await page.goto('/');
      await page.waitForFunction(() => navigator.serviceWorker?.controller);
      // The app reloads once on controllerchange when a newly installed worker
      // takes over. Let that navigation (and its load listener) settle before
      // evaluating, rather than racing the controller's first appearance.
      await page.waitForTimeout(1200);
      await page.waitForLoadState('domcontentloaded');
      await page.evaluate(async (url) => {
        const registration = await navigator.serviceWorker.ready;
        registration.active?.postMessage({ type: 'jm-pin', url });
      }, mediaUrl);
      await expect.poll(() => page.evaluate(async (url) => {
        const cache = await caches.open('jm-media');
        return Boolean(await cache.match(url));
      }, mediaUrl)).toBe(true);

      await context.setOffline(true);
      const sliced = await page.evaluate(async (url) => {
        const response = await fetch(url, { headers: { Range: 'bytes=2-4' } });
        return {
          status: response.status,
          contentRange: response.headers.get('Content-Range'),
          body: [...new Uint8Array(await response.arrayBuffer())],
        };
      }, mediaUrl);
      expect(sliced).toEqual({ status: 206, contentRange: 'bytes 2-4/8', body: [2, 3, 4] });
    } finally {
      await context.setOffline(false);
      server.close();
      await once(server, 'close');
    }
  });
});
