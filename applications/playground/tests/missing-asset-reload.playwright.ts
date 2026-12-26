/** A page that meets a server holding another build reloads until its assets are there. */

import { expect, type Page, test } from '@playwright/test';

import { MISSING_ASSET_RELOAD } from '../src/missing-asset-reload.ts';

/** The seconds the page waits before each reload. */
const delays = [1, 3, 8, 20];
const origin = 'https://deploy.example.invalid';
const stylesheet = `<link rel="stylesheet" href="/assets/new/page.css">`;
const startScript = `<script type="module">import "/assets/new/entry.js";</script>`;

/** Serves one page, and answers each asset request with `asset`. Returns how often the page loaded. */
async function serve(
  page: Page,
  markup: string,
  asset: (loads: number) => 'missing' | 'present' | 'blocked',
) {
  let loads = 0;
  await page.route('**/*', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') {
      loads++;
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><head>${MISSING_ASSET_RELOAD}${markup}</head><body>page</body>`,
      });
      return;
    }
    const answer = asset(loads);
    if (answer === 'blocked') await route.abort();
    else if (answer === 'missing')
      await route.fulfill({ status: 404, contentType: 'text/html', body: 'not found' });
    else if (pathname.endsWith('.css'))
      await route.fulfill({ contentType: 'text/css', body: 'body { color: rgb(1, 2, 3) }' });
    else
      await route.fulfill({
        contentType: 'text/javascript',
        body: "document.body.dataset.started = ''",
      });
  });
  await page.clock.install();
  await page.goto(origin);
  return () => loads;
}

/** Runs out the wait before the next reload, once the page has asked for it. */
async function finishDelay(page: Page, attempt: number) {
  await page.waitForFunction(
    (count) => sessionStorage.getItem('cinder-missing-asset-reloads')?.startsWith(`${count},`),
    attempt + 1,
  );
  const reloaded = page.waitForEvent('load');
  await page.clock.runFor((delays[attempt] ?? 0) * 1000);
  await reloaded;
}

test('reloads until the stylesheet is there, then stops', async ({ page }) => {
  const loads = await serve(page, stylesheet, (count) => (count < 3 ? 'missing' : 'present'));
  await finishDelay(page, 0);
  await finishDelay(page, 1);
  await expect(page.locator('body')).toHaveCSS('color', 'rgb(1, 2, 3)');
  await page.clock.runFor(60_000);
  expect(loads()).toBe(3);
});

test('reloads when the module the page starts from is missing', async ({ page }) => {
  await serve(page, startScript, (count) => (count === 1 ? 'missing' : 'present'));
  await finishDelay(page, 0);
  await expect(page.locator('body')).toHaveAttribute('data-started', '');
});

test('gives up when the asset never arrives', async ({ page }) => {
  const loads = await serve(page, stylesheet, () => 'missing');
  for (const attempt of delays.keys()) await finishDelay(page, attempt);
  await page.clock.runFor(60_000);
  expect(loads()).toBe(delays.length + 1);
});

test('leaves a page alone when the request is blocked or the file is not ours', async ({
  page,
}) => {
  const elsewhere = '<link rel="stylesheet" href="https://fonts.example.invalid/assets/font.css">';
  const loads = await serve(page, `${stylesheet}${elsewhere}`, () => 'blocked');
  await page.clock.runFor(60_000);
  expect(loads()).toBe(1);
});
