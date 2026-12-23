/// <reference lib="dom" />
/**
 * COR-3466: Pagination renders real links. "Unhydrated" is the server HTML with its scripts removed
 * (`scripts/server-rendered-page.ts`), checked with JavaScript both off and on. The last block
 * mounts the same component and checks that a modified click opens a new tab.
 */

import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL(
  '../../../pagination/browser/fixtures/link-pagination.svelte',
  import.meta.url,
).pathname;
const PATH = '/server-rendered/link-pagination';
const address = (path: string): string => new URL(path, FIXTURE_ORIGIN).href;

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

async function expectLinks(page: Page): Promise<void> {
  // No buttons at all, so a client-only or button-drawn pagination fails here.
  await expect(page.locator('.cinder-pagination button')).toHaveCount(0);

  const middle = page.getByTestId('middle');
  await expect(middle.locator('a.cinder-pagination__page')).toHaveText(['1', '4', '5', '6', '10']);
  for (const number of [1, 4, 5, 6, 10]) {
    await expect(
      middle.locator('a.cinder-pagination__page', { hasText: `${number}` }).first(),
    ).toHaveAttribute('href', `${PATH}/page/${number}`);
  }
  await expect(middle.locator('.cinder-pagination__ellipsis')).toHaveCount(2);
  await expect(middle.locator('[aria-current="page"]')).toHaveText('5');

  const previous = middle.getByRole('link', { name: 'Go to previous page' });
  await expect(previous).toHaveAttribute('href', `${PATH}/page/4`);
  await expect(previous).toHaveAttribute('rel', 'prev');
  const next = middle.getByRole('link', { name: 'Go to next page' });
  await expect(next).toHaveAttribute('href', `${PATH}/page/6`);
  await expect(next).toHaveAttribute('rel', 'next');

  for (const [testId, name] of [
    ['first', 'Go to previous page'],
    ['last', 'Go to next page'],
    ['cursor', 'Go to previous page'],
  ] as const) {
    const unavailable = page.getByTestId(testId).locator(`a[aria-label="${name}"]`);
    await expect(unavailable).toHaveAttribute('aria-disabled', 'true');
    expect(await unavailable.getAttribute('href')).toBeNull();
  }
  const cursorNext = page.getByTestId('cursor').getByRole('link', { name: 'Go to next page' });
  await expect(cursorNext).toHaveAttribute('href', `${PATH}/after/b`);
  await expect(cursorNext).toHaveAttribute('rel', 'next');
  await expect(page.getByTestId('cursor').locator('.cinder-pagination__page')).toHaveCount(0);
}

async function answer(page: Page, url: string): Promise<void> {
  await page
    .context()
    .route(url, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<p>next page</p>' }),
    );
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test('the server HTML holds the links', async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      await expectLinks(page);
    });

    for (const [testId, name, path] of [
      ['middle', 'Go to page 6', `${PATH}/page/6`],
      ['middle', 'Go to previous page', `${PATH}/page/4`],
      ['cursor', 'Go to next page', `${PATH}/after/b`],
    ] as const) {
      test(`following "${name}" in the ${testId} pagination navigates`, async ({ page }) => {
        await openServerRenderedPage(page, rendered, { path: PATH });
        await answer(page, address(path));
        await page.getByTestId(testId).getByRole('link', { name }).click();
        await expect(page).toHaveURL(address(path));
      });
    }
  });
}

test('hydrated, a modified click opens a new tab and leaves this one', async ({
  page,
  context,
}) => {
  await page.goto(fixtureRoute('link-pagination'), { waitUntil: 'load' });
  const here = page.url();
  const link = page.getByTestId('middle').getByRole('link', { name: 'Go to page 6' });

  // A response that lands while Playwright is still attaching to the tab leaves the tab unreported
  // (seen in Playwright 1.63), so the answer waits until the tab has been.
  const opened = context.waitForEvent('page');
  await context.route(address(`${PATH}/page/6`), async (route) => {
    await opened;
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<p>next page</p>' });
  });
  await link.click({ modifiers: ['ControlOrMeta'] });
  const tab = await opened;

  await expect(tab).toHaveURL(address(`${PATH}/page/6`));
  await expect(page).toHaveURL(here);
  await tab.close();
});
