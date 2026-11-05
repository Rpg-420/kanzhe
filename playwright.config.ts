import { defineConfig, devices } from '@playwright/test';

/**
 * Browser smoke tests for the web app.
 *
 * The suite deliberately needs no database: the home page already handles a
 * missing API, and the search test fulfils `/tracks?q=` with a route stub. That
 * keeps CI honest about the UI contract (palette, suggestions, navigation)
 * without duplicating the API's own test suite.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:3100',
    trace: 'on-first-retry',
    locale: 'fa-IR',
    // The production service worker intercepts `/api/v1/*` itself, which would
    // bypass `page.route()` stubs and hit the real (often absent) API. The smoke
    // suite is about the UI contract, so keep the SW out of its way.
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev --workspace apps/web',
    url: 'http://localhost:3100',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { NEXT_PUBLIC_API_URL: 'http://localhost:4001' },
  },
});
