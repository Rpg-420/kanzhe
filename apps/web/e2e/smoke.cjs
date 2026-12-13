#!/usr/bin/env node
/* global document, localStorage, getComputedStyle, MouseEvent */
/* eslint-disable @typescript-eslint/no-require-imports -- this is a plain Node CLI script, not app code */
/**
 * End-to-end smoke test for the Jamio web app.
 *
 * These are the failures that reached production and cost real time to find:
 * the palette did nothing, the login card sat in the middle of the page, the
 * player could not be closed, and the crawler searched only one language. None
 * of them are visible to unit tests — the browser has to actually run.
 *
 * Two contexts on purpose:
 *   • signed OUT — the visitor view: header login, palette, no page errors;
 *   • signed IN (QA_TOKEN) — the parts behind auth: playback and admin crawler.
 *
 * Usage:  node apps/web/e2e/smoke.cjs [baseUrl]
 * Env:    BASE_URL (default https://m.jamio.ir), QA_TOKEN (admin session token).
 * Exits 0 only when every check passes.
 */
const { chromium } = require('playwright');

const BASE = process.argv[2] || process.env.BASE_URL || 'https://m.jamio.ir';
const TOKEN = process.env.QA_TOKEN || '';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
function skip(name, why) {
  results.push({ name, ok: true, skipped: true, detail: why });
  console.log(`SKIP  ${name} — ${why}`);
}

/** Poll a selector until it appears instead of guessing one fixed delay. */
async function waitFor(page, selector, timeout = 20_000) {
  try {
    await page.waitForSelector(selector, { timeout });
    return true;
  } catch {
    return false;
  }
}

(async () => {
  const browser = await chromium.launch();

  // ── Visitor view ──────────────────────────────────────────────────────────
  const visitor = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await visitor.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 200)));

  const res = await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => null);
  const status = res?.status() ?? (await page.request.get(BASE)).status();
  await page.waitForTimeout(4000);

  check('home responds 200', status === 200, `status=${status}`);
  check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));

  // Palette: click a swatch that is NOT already active, or the assertion proves
  // nothing (clicking the active palette is a no-op by design).
  const hasSwatches = await waitFor(page, 'button.jm-theme-swatch');
  if (hasSwatches) {
    const before = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
    const violet = page.locator('button.jm-theme-swatch[aria-label="بنفش"]');
    const swatch = (await violet.count()) ? violet : page.locator('button.jm-theme-swatch').nth(1);
    await swatch.click();
    await page.waitForTimeout(700);
    const after = await page.evaluate(() => ({
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      palette: document.documentElement.dataset.palette ?? null,
    }));
    check('palette swatch changes --accent', !!after.palette && after.accent !== before, `${before} → ${after.accent} (${after.palette})`);
  } else {
    check('palette swatches render', false, 'no button.jm-theme-swatch within 20s');
  }

  // Login is a dialog opened from the header, not a permanent page section.
  // A freshly deployed service worker can reload the page mid-check ("execution
  // context destroyed"); settle first and tolerate one retry rather than failing
  // the suite on a timing artefact.
  const login = page.locator('button[aria-label="ورود"], button:has-text("ورود"), a:has-text("ورود")').first();
  const readModal = () => page.evaluate(() => {
    const m = document.querySelector('.jm-auth-modal');
    return m ? { present: true, inputs: m.querySelectorAll('input').length } : { present: false, inputs: 0 };
  }).catch(() => null);

  if (await login.count()) {
    let modal = null;
    for (let attempt = 0; attempt < 2 && !modal?.present; attempt += 1) {
      await login.click().catch(() => {});
      await page.waitForTimeout(900);
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      modal = await readModal();
    }
    check('login opens as a dialog', Boolean(modal?.present && modal.inputs > 0), `inputs=${modal?.inputs ?? 0}`);
    await page.evaluate(() => {
      document.querySelector('.jm-auth-modal button[aria-label]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }).catch(() => {});
    await page.waitForTimeout(400);
    check('login dialog closes', await page.evaluate(() => !document.querySelector('.jm-auth-modal')).catch(() => false));
  } else {
    check('header login control exists', false);
  }
  await visitor.close();

  // ── Signed-in view ────────────────────────────────────────────────────────
  if (!TOKEN) {
    skip('player bar appears / closes', 'QA_TOKEN not set');
    skip('crawler language tabs', 'QA_TOKEN not set');
    skip('crawler tabs are localised', 'QA_TOKEN not set');
  } else {
    const authed = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await authed.addInitScript((t) => {
      try { localStorage.setItem('jm_token', t); } catch { /* ignore */ }
    }, TOKEN);
    const app = await authed.newPage();
    await app.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => null);
    await app.waitForTimeout(6000);

    const play = app.getByText('▶ پخش', { exact: true }).first();
    // The rails hydrate after the shell; give them a real window instead of a
    // guessed delay (6 s was enough on a warm cache but not on a cold one).
    const playReady = await play.waitFor({ timeout: 25_000 }).then(() => true).catch(() => false);
    if (playReady) {
      await play.click();
      const appeared = await waitFor(app, '.jm-player', 20_000);
      await app.evaluate(() => {
        document.querySelector('.jm-player-side')?.querySelector('button')?.click();
      });
      await app.waitForTimeout(800);
      check('player bar appears on play', appeared);
      check('player bar can be closed', await app.evaluate(() => !document.querySelector('.jm-player')));
    } else {
      check('a play button exists for a signed-in visitor', false);
    }

    await app.goto(`${BASE}/admin/sources`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => null);
    await app.waitForTimeout(5000);
    await app.getByText('خزش بر اساس ژانر').first().click().catch(() => null);
    await app.waitForTimeout(2500);
    const tabs = await app.evaluate(() =>
      [...document.querySelectorAll('[role="tablist"][aria-label="زبان جستجو"] button')].map((b) => b.textContent.trim()));
    check('crawler has 3 language tabs', tabs.length === 3, tabs.join(', '));

    // The chips must speak the selected tab's language; the admin reported the
    // English and Finglish tabs still listing Persian tags.
    const chipTexts = async () =>
      app.evaluate(() => [...document.querySelectorAll('button')]
        .map((b) => (b.textContent || '').trim())
        .filter((t) => /پاپ|pop/i.test(t) && t.length < 24));
    await app.getByRole('tab', { name: 'English' }).click().catch(() => null);
    await app.waitForTimeout(1300);
    const enChips = await chipTexts();
    const enOk = enChips.some((t) => /Persian Pop|^Pop\b/i.test(t));
    check('English tab shows English tags', enOk, enChips.slice(0, 3).join(' | '));

    await app.getByRole('tab', { name: 'فینگلیش' }).click().catch(() => null);
    await app.waitForTimeout(1300);
    const fingChips = await chipTexts();
    check('Finglish tab shows Finglish tags', fingChips.some((t) => /^pop( farsi)?/i.test(t)), fingChips.slice(0, 3).join(' | '));
    await authed.close();
  }

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((err) => {
  console.error('smoke test crashed:', err);
  process.exit(2);
});
