import { expect, test } from '@playwright/test';

/**
 * Every top-level route must at least LEAVE the Suspense fallback.
 *
 * The other suites only open `/` (hydration.spec.ts) or `/room` (smoke), so a
 * route that renders the shell's «در حال بارگذاری…» fallback forever, or that
 * throws while hydrating, stayed green in CI while being dead in a browser.
 * This walks the real route list and asserts two cheap invariants per route:
 * the document answers, `main` is not the loading fallback, and no page error
 * was thrown. It needs no API: a refused catalogue call renders the page's own
 * error state, which is exactly what we want to keep distinguishable from a
 * page that never renders at all.
 *
 * Dynamic routes use an id that does not exist on purpose: a 404 message is a
 * rendered page, an unhandled throw is not.
 */
const ROUTES = [
  '/',
  '/archive',
  '/albums',
  '/album',
  '/podcasts',
  '/podcasts/offline',
  '/radio',
  '/profile',
  '/profile/security',
  '/wrapped',
  '/karaoke',
  '/room',
  '/car',
  '/feed',
  '/install',
  '/admin',
  '/admin/settings',
  '/track/00000000-0000-0000-0000-000000000000',
  '/artist/missing-artist',
  '/u/missing-user',
  '/playlist/missing-playlist',
];

/**
 * Cheap accessibility invariants, no axe dependency: every interactive element
 * has an accessible name, every image an alt, every field a label.
 */
function a11yProblems(): string[] {
  const name = (el: Element) =>
    (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim()
    || (el.querySelector('img[alt]')?.getAttribute('alt') ?? '');
  const problems: string[] = [];
  for (const el of document.querySelectorAll('button, [role="button"], a[href]')) {
    if (el.closest('[aria-hidden="true"]')) continue;
    if (!name(el)) problems.push(`unnamed ${el.tagName.toLowerCase()}: ${el.outerHTML.slice(0, 100)}`);
  }
  for (const img of document.querySelectorAll('img')) {
    if (!img.hasAttribute('alt')) problems.push(`img without alt: ${img.outerHTML.slice(0, 100)}`);
  }
  for (const input of document.querySelectorAll<HTMLElement>('input, select, textarea')) {
    const labelled = (input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`))
      || input.closest('label')
      || input.getAttribute('aria-label')
      || input.getAttribute('aria-labelledby')
      || input.getAttribute('placeholder');
    if (!labelled) problems.push(`unlabeled field: ${input.outerHTML.slice(0, 100)}`);
  }
  return problems;
}

for (const route of ROUTES) {
  test(`${route} renders past the loading fallback`, async ({ page }) => {
    test.slow();
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    const res = await page.goto(route, { waitUntil: 'load' });
    expect(res?.status(), `${route} answered ${res?.status()}`).toBeLessThan(500);

    // The fallback is a single paragraph; wait for anything else to appear.
    await expect(page.locator('main')).not.toHaveText(/^\s*در حال بارگذاری…\s*$/, { timeout: 30_000 });
    expect(pageErrors, `${route} threw in the browser`).toEqual([]);
    expect(await page.evaluate(a11yProblems), `${route} has unnamed controls`).toEqual([]);
  });
}
