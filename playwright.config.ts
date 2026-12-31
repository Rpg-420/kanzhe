import { execFileSync } from 'node:child_process';
import { defineConfig, devices } from '@playwright/test';

/**
 * Two browser suites that must not get in each other's way:
 *
 * 1. `smoke.spec.ts` — the UI contract. Needs no database and stubs the few API
 *    calls it cares about with `page.route`, so it starts its own dev server and
 *    is the only suite in the default run.
 * 2. `live.spec.ts` — the real happy path against a running API and a built web
 *    app (`next start`). It is selected only when `E2E_LIVE=1` is set or both
 *    services already answer, so the default run never pays for it. It never
 *    stubs a route, and skips itself with a clear message when a service is
 *    missing, so a CI job without the stack stays green.
 *
 * The live stack is external: boot it yourself (the recipe is at the top of
 * e2e/live.spec.ts). `next start` must already have been built against the API
 * origin, so there is nothing sensible for this config to boot for it.
 */
const API_BASE = (process.env.E2E_API_URL ?? 'http://127.0.0.1:4999').replace(/\/$/, '');
/**
 * One canonical web origin for the stub suite: the dev server below and
 * `use.baseURL` must agree, otherwise `page.goto('/')` and the webServer probe
 * target different hosts. The live suite may override it with E2E_WEB_URL.
 */
const CANONICAL_WEB_BASE = 'http://127.0.0.1:3100';
const WEB_BASE = (process.env.E2E_WEB_URL ?? CANONICAL_WEB_BASE).replace(/\/$/, '');

const LIVE_FLAG = (process.env.E2E_LIVE ?? '').trim().toLowerCase();
const LIVE_FORCED = LIVE_FLAG === '1' || LIVE_FLAG === 'true';

/**
 * Cheap liveness probe: any HTTP answer below 500 means a server is there.
 * Playwright config must be a plain object, so the probe runs in a short-lived
 * child process — a refused connection costs milliseconds and only happens when
 * nobody is listening.
 */
function answers(url: string): boolean {
  const script = `fetch(${JSON.stringify(url)},{signal:AbortSignal.timeout(1200),redirect:'manual'})`
    + '.then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))';
  try {
    execFileSync(process.execPath, ['-e', script], { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

// Forced when asked, else auto-detected — a developer with the stack up gets the
// live suite for free, everyone else gets the fast stub suite.
const liveSelected = LIVE_FORCED || (answers(`${API_BASE}/api/v1/sources`) && answers(`${WEB_BASE}/`));

export default defineConfig({
  testDir: './e2e',
  // The stub suite runs against a DEV server, which compiles a route on its
  // first hit (6 s measured for /room alone) while several workers request
  // different routes at once. 30 s made correct tests time out, so the budget
  // is generous on purpose; a real regression still fails on the assertion.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // A single Next dev compiler serves all routes; avoid competing cold navigations.
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: CANONICAL_WEB_BASE,
    trace: 'on-first-retry',
    locale: 'fa-IR',
    // The production service worker intercepts `/api/v1/*` itself, which would
    // bypass `page.route()` stubs and hide a cold server from the live suite.
    // Both suites want the server's real answer, so keep the SW out.
    serviceWorkers: 'block',
  },
  projects: [
    {
      name: 'chromium',
      testMatch: /(smoke|hero|features|catalog-admin|admin-state|hydration|routes|a11y)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], baseURL: CANONICAL_WEB_BASE },
    },
    // Selected only when a stack is present, so plain `npx playwright test`
    // stays fast and self-contained everywhere else.
    ...(liveSelected
      ? [{
          name: 'live',
          testMatch: /(live|auth-2fa)\.spec\.ts/,
          use: { ...devices['Desktop Chrome'], baseURL: WEB_BASE },
        }]
      : []),
  ],
  // The stub suite gets its own dev server. In live mode the app is already
  // running (and was built against the live API), so a second server would
  // either collide on the port or test the wrong bundle.
  webServer: liveSelected
    ? undefined
    : {
        command: 'npm run dev --workspace apps/web',
        url: CANONICAL_WEB_BASE,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { NEXT_PUBLIC_API_URL: 'http://localhost:4001' },
      },
});
