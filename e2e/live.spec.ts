import { expect, test } from '@playwright/test';
import { openAuth } from './helpers';

/**
 * The real happy path — no `page.route()` anywhere in this file.
 *
 * It talks to a stack that is already running:
 *
 *   1. Postgres on :5499 (throwaway data dir)
 *   2. API      on :4999  (PORT=4999, DATABASE_URL=postgres://…:5499/…,
 *                          KANZHE_SCHEDULER=0, ADMIN_BOOTSTRAP_EMAIL=admin@example.com)
 *   3. Web      on :3100  (`next build` + `next start` with
 *                          NEXT_PUBLIC_API_URL=http://127.0.0.1:4999)
 *
 * Both origins are overridable with `E2E_API_URL` / `E2E_WEB_URL`. When either
 * service is missing the whole file skips with the reason, so a CI job without
 * the stack stays green; `playwright.config.ts` also leaves this project out
 * unless the services answer or `E2E_LIVE=1` asks for it.
 *
 * Register is rate-limited to 5/min per IP, so this file registers exactly one
 * account per run and reuses it for every step.
 */

const API = (process.env.E2E_API_URL ?? 'http://127.0.0.1:4999').replace(/\/$/, '');
const WEB = (process.env.E2E_WEB_URL ?? 'http://127.0.0.1:3100').replace(/\/$/, '');

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

/** Populated by `beforeAll`; a plain string so the test can skip, not fail. */
let unreachable: string | null = null;

test.beforeAll(async ({ request }) => {
  const problems: string[] = [];
  for (const [label, url] of [['API', `${API}/api/v1/sources`], ['web app', `${WEB}/`]] as const) {
    try {
      const res = await request.get(url, { timeout: 5000, failOnStatusCode: false });
      if (res.status() >= 400) problems.push(`${label} at ${url} answered ${res.status()}`);
    } catch (err) {
      problems.push(`${label} at ${url} is unreachable (${(err as Error).message.split('\n')[0]})`);
    }
  }
  // A CI/live run that cannot reach the stack must fail, not silently skip the
  // whole suite: E2E_LIVE=1 is an explicit contract that the stack is up.
  if (problems.length > 0 && process.env.E2E_LIVE === '1') {
    throw new Error(`Live stack not available — ${problems.join('; ')}`);
  }
  unreachable = problems.length > 0
    ? `Live stack not available — ${problems.join('; ')}. Start the API on :4999 and the web app on :3100, or set E2E_API_URL / E2E_WEB_URL.`
    : null;
});

test('register → create playlist → share → 404 → sign out, against the live API', async ({ page, request }) => {
  test.skip(unreachable !== null, unreachable ?? '');
  test.setTimeout(90_000);

  // Playwright reuses module state on retry. Include the attempt so a retry can
  // register instead of colliding with the account created by the failed try.
  const attempt = `${stamp}-attempt-${test.info().retry + 1}`;
  const account = {
    displayName: `Live E2E ${attempt}`,
    email: `live-e2e-${attempt}@example.com`,
    password: 'live-e2e-password-123',
  };
  const playlistTitle = `Live playlist ${attempt}`;

  const registerForm = page.locator('form').filter({ has: page.locator('input[name="displayName"]') });

  await test.step('register a unique account and land on the home page logged in', async () => {
    await page.goto(`${WEB}/`);
    await openAuth(page);
    await expect(registerForm).toBeVisible();

    await registerForm.locator('input[name="displayName"]').fill(account.displayName);
    await registerForm.locator('input[name="email"]').fill(account.email);
    await registerForm.locator('input[name="password"]').fill(account.password);
    await registerForm.getByRole('button').click();

    // Logged in: the header shows the name + sign-out, the auth card is gone.
    // The home page's own account strip also prints the name, so scope this to
    // the site header; a page-wide exact-text match is a strict-mode race.
    await expect(
      page.locator('header.jm-top-header').getByText(account.displayName, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /خروج|Sign out/ })).toBeVisible();
    await expect(registerForm).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`^${WEB}/?`));
    await expect(page.locator('h1.jm-home-logo:visible').first()).toBeVisible();

    const token = await page.evaluate(() => localStorage.getItem('jm_token'));
    expect(token, 'the register response must be stored as the session token').toBeTruthy();

    // The API agrees with the browser about who just signed in.
    const me = await request.get(`${API}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status()).toBe(200);
    expect((await me.json()).user.displayName).toBe(account.displayName);

    // The empty-state contract for a brand-new account, before any playlist.
    await expect(page.getByText(/هنوز پلی‌لیستی نداری|No playlists yet/)).toBeVisible();
  });

  let playlistHref = '';

  await test.step('create a playlist through the UI and see it listed', async () => {
    const createForm = page.locator('form').filter({ has: page.locator('input[name="title"]') });
    await createForm.locator('input[name="title"]').fill(playlistTitle);
    await createForm.getByRole('button').click();

    const chip = page.getByRole('link', { name: playlistTitle, exact: true });
    await expect(chip).toBeVisible();
    playlistHref = (await chip.getAttribute('href')) ?? '';
    expect(playlistHref).toMatch(/^\/playlist\/[\w-]+$/);

    // The API lists it for this owner, as one row we can trust.
    const list = await request.get(`${API}/api/v1/playlists`, {
      headers: { Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('jm_token'))}` },
    });
    expect(list.status()).toBe(200);
    const body = (await list.json()) as { playlists: Array<{ id: string; title: string }> };
    expect(body.playlists.map((p) => p.title)).toContain(playlistTitle);
  });

  await test.step('add the first archived track when the archive has one', async () => {
    // «آرشیو موسیقی خالی است» (the empty-library hero) also contains «آرشیو»,
    // so a bare /آرشیو/ matched two sections and tripped strict mode whenever
    // the archive was empty. Target the track-list heading exactly.
    const archive = page.locator('section').filter({ has: page.getByRole('heading', { name: /ترک‌های آرشیو|Archive tracks/ }) });
    await expect(archive).toBeVisible();
    const addSelects = archive.locator('li select');
    const rows = await addSelects.count();

    if (rows === 0) {
      // No admin/import path in this stack and nothing seeded: the documented
      // empty archive is a legitimate state, so assert it instead of faking a
      // track with a route stub.
      await expect(archive.getByText(/نتیجه‌ای نیست|No results/)).toBeVisible();
      test.info().annotations.push({ type: 'note', description: 'archive empty — playlist stays empty for this run' });
      return;
    }

    const firstTitle = (await archive.locator('li').first().locator('button').first().innerText()).trim();
    const playlistId = playlistHref.split('/').pop() ?? '';
    await addSelects.first().selectOption(playlistId);
    await expect(page.getByText(/به پلی‌لیست اضافه شد|Added to the playlist/)).toBeVisible();

    await page.goto(`${WEB}${playlistHref}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(playlistTitle);
    await expect(page.getByText(firstTitle, { exact: false }).first()).toBeVisible();
  });

  await test.step('open the share URL: it renders the playlist, not a stub', async () => {
    await page.goto(`${WEB}${playlistHref}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(playlistTitle);
    await expect(page.getByRole('link', { name: account.displayName })).toHaveAttribute('href', /^\/u\/[\w-]+$/);

    const share = await request.get(`${API}${playlistHref.replace(/^\/playlist/, '/api/v1/playlists')}`, {
      headers: { Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('jm_token'))}` },
    });
    expect(share.status()).toBe(200);
    expect((await share.json()).playlist.title).toBe(playlistTitle);
  });

  await test.step('a bogus id is a clean 404, not a 500 or a fake playlist', async () => {
    const bogus = `live-e2e-missing-${stamp}`;
    const res = await request.get(`${API}/api/v1/playlists/${bogus}`);
    expect(res.status()).toBe(404);
    expect((await res.json()).error).toBe('not found');

    // …and the share page says so without throwing. (Scoped to the message:
    // Next's route announcer is also a `role="alert"`.)
    await page.goto(`${WEB}/playlist/${bogus}`);
    await expect(page.getByText(/پلی‌لیست پیدا نشد یا خصوصی است|Playlist not found/)).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toBeHidden();
  });

  await test.step('sign out', async () => {
    await page.goto(`${WEB}/`);
    await page.getByRole('button', { name: /خروج|Sign out/ }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('jm_token'))).toBeNull();
    // Signing out closes the dialog; reload so the header re-reads the (empty)
    // session instead of clicking a button that still thinks it is signed in.
    await page.reload();
    await openAuth(page);
    await expect(registerForm).toBeVisible();
  });
});
