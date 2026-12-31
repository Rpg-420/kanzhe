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

test('register → create playlist → share → 404 → sign out, against the live API', async ({ page }) => {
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

  const modal = page.locator('#authModal');
  const header = page.locator('header.topbar');
  const accountLink = header.getByRole('link', { name: 'حساب کاربری' });
  const logout = header.getByRole('button', { name: 'خروج از حساب' });
  const sidebar = page.locator('aside.sidebar');
  const signup = modal.getByRole('tab', { name: 'عضویت جدید' });
  const registerForm = modal.locator('form').filter({ has: page.locator('#authNameInput') });

  await test.step('register a unique account and land on the home page logged in', async () => {
    await page.goto(`${WEB}/`);
    await openAuth(page);
    await signup.click();
    await expect(registerForm).toBeVisible();
    await registerForm.locator('#authNameInput').fill(account.displayName);
    await registerForm.locator('#authContactInput').fill(account.email);
    await registerForm.locator('#authPwInput').fill(account.password);
    await registerForm.locator('button[type=submit]').click();
    await expect(modal).toBeHidden();
    await expect(accountLink).toBeVisible();
    await expect(logout).toBeVisible();
    await expect(page).toHaveURL(`${WEB}/`);
    await expect(sidebar.getByRole('link', { name: 'خانه', exact: true })).toHaveClass(/active/);
    expect(await page.evaluate(() => Boolean(localStorage.getItem('jm_token')))).toBe(true);

    // A fresh page must recover this exact user from the persisted session.
    const me = page.waitForResponse(`${API}/api/v1/auth/me`);
    await page.goto('/profile');
    const response = await me;
    expect(response.status()).toBe(200);
    expect((await response.json()).user.displayName).toBe(account.displayName);
    await expect(logout).toBeVisible();
    await expect(page.getByText(/هنوز پلی‌لیستی نداری|No playlists yet/)).toBeVisible();
  });

  let playlistHref = '';
  await test.step('create a playlist through the UI and see it listed', async () => {
    // The sidebar creates an auto-named list; the owner edits its title on the detail page.
    await sidebar.getByRole('button', { name: 'ساخت پلی‌لیست جدید' }).click();
    const chip = sidebar.getByRole('link', { name: /پلی‌لیست ۱/ });
    await expect(chip).toBeVisible();
    playlistHref = (await chip.getAttribute('href')) ?? '';
    expect(playlistHref).toMatch(/^\/playlist\/[\w-]+$/);
    await chip.click();
    await page.getByRole('button', { name: /ویرایش پلی‌لیست|Edit playlist/ }).click();
    const edit = page.locator('form').filter({ has: page.getByLabel(/^(عنوان|Title)$/) });
    await edit.getByLabel(/^(عنوان|Title)$/).fill(playlistTitle);
    await edit.locator('button[type=submit]').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(playlistTitle);

    const listResponse = page.waitForResponse(`${API}/api/v1/playlists`);
    await page.reload();
    const list = await listResponse;
    expect(list.status()).toBe(200);
    expect((await list.json()).playlists).toContainEqual(expect.objectContaining({
      id: playlistHref.split('/').pop(), title: playlistTitle,
    }));
    await expect(sidebar.getByTitle(playlistTitle)).toHaveAttribute('href', playlistHref);
  });

  await test.step('add the first archived track when the archive has one', async () => {
    const archiveResponse = page.waitForResponse(r => r.url().startsWith(`${API}/api/v1/archive?`));
    await page.goto('/archive');
    await expect(page.getByRole('heading', { name: /آرشیو موسیقی|Music archive/, level: 1 })).toBeVisible();
    const archive = await archiveResponse;
    expect(archive.status()).toBe(200);
    const { total, tracks } = await archive.json();
    if (total === 0) {
      expect(tracks).toEqual([]);
      await expect(page.getByText(/ترکی با این فیلترها پیدا نشد|No tracks match these filters/)).toBeVisible();
      test.info().annotations.push({ type: 'note', description: 'archive empty — playlist stays empty for this run' });
      return;
    }
    const firstTitle = tracks[0].title;
    await expect(page.locator('ul.jm-list .jm-row-title').first()).toHaveText(firstTitle);
    await page.goto(playlistHref);
    const add = page.locator('section[aria-labelledby="jm-add-tracks"]');
    await add.getByRole('textbox').fill(firstTitle);
    await add.locator('button[type=submit]').click();
    const result = add.getByRole('listitem').filter({ has: page.getByText(firstTitle, { exact: true }) });
    const added = page.waitForResponse(r => r.request().method() === 'POST' &&
      r.url() === `${API}/api/v1/playlists/${playlistHref.split('/').pop()}/items`);
    await result.filter({ hasText: tracks[0].artistName }).first().getByRole('button').click();
    const item = await added;
    expect(item.ok()).toBe(true);
    expect(item.request().postDataJSON().trackId).toBe(tracks[0].id);
    await expect(page.getByText(/آهنگ به پلیلیست اضافه شد|Track added to the playlist/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(playlistTitle);
    await expect(page.locator('ol.jm-list .jm-row-title')).toHaveText(firstTitle);
  });

  await test.step('open the share URL: it renders the playlist, not a stub', async () => {
    const shareResponse = page.waitForResponse(`${API}${playlistHref.replace('/playlist/', '/api/v1/playlists/')}`);
    await page.goto(playlistHref);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(playlistTitle);
    await expect(page.getByRole('link', { name: account.displayName })).toHaveAttribute('href', /^\/u\/[\w-]+$/);
    const share = await shareResponse;
    expect(share.status()).toBe(200);
    expect((await share.json()).playlist.title).toBe(playlistTitle);
  });

  await test.step('a bogus id is a clean 404, not a 500 or a fake playlist', async () => {
    const bogus = `live-e2e-missing-${stamp}`;
    const missing = page.waitForResponse(`${API}/api/v1/playlists/${bogus}`);
    await page.goto(`/playlist/${bogus}`);
    const res = await missing;
    expect(res.status()).toBe(404);
    expect((await res.json()).error).toBe('not found');
    await expect(page.getByText(/پلی‌لیست پیدا نشد یا خصوصی است|Playlist not found/)).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toBeHidden();
  });

  await test.step('sign out', async () => {
    await page.goto('/');
    await logout.click();
    await expect(accountLink).toBeHidden();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('jm_token') === null)).toBe(true);
    await page.reload();
    await openAuth(page);
    await signup.click();
    await expect(registerForm).toBeVisible();
  });
});
