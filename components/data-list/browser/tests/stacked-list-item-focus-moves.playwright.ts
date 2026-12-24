/// <reference lib="dom" />
/**
 * COR-3457: a browser drops focus from an element it moves, which happy-dom does not. A row that
 * loses its button, or is sorted elsewhere by the next read, keeps focus, and a person who used
 * the mouse sees no ring for it. The `focus-moves` fixture stands in for the next read with hooks
 * on `window`, since a click on a button of the page would move focus itself.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';

type Hooks = {
  sortRows: () => void;
  retryAndSort: (id: string) => void;
  removeRow: (id: string) => void;
};

async function open(page: Page) {
  await page.goto(fixtureRoute('stacked-list-item', { fixtureName: 'focus-moves' }), {
    waitUntil: 'load',
  });
  const row = page.locator('[data-row="a"]');
  const retry = row.getByRole('button', { name: 'Retry' });
  await retry.waitFor({ state: 'visible' });
  const order = () =>
    page
      .locator('[data-row]')
      .evaluateAll((rows) => rows.map((element) => element.getAttribute('data-row')).join(' '));
  const ringed = () => row.evaluate((element) => element.matches(':focus-visible'));
  return { row, retry, order, ringed };
}

const sortRows = (page: Page) => page.evaluate(() => (window as unknown as Hooks).sortRows());

test('a keyboard user keeps the row, and its ring, when its button goes and it is sorted away', async ({
  page,
}) => {
  const { row, retry, order, ringed } = await open(page);
  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row).toBeFocused();
  expect(await ringed()).toBe(true);

  await sortRows(page);
  expect(await order()).toBe('b c a');
  await expect(row).toBeFocused();
  expect(await ringed()).toBe(true);
});

test('a mouse user keeps the row without a ring', async ({ page }) => {
  const { row, retry, order, ringed } = await open(page);
  await retry.click();
  await expect(row).toBeFocused();
  expect(await ringed()).toBe(false);

  await sortRows(page);
  expect(await order()).toBe('b c a');
  await expect(row).toBeFocused();
  expect(await ringed()).toBe(false);
});

test('one update that takes the button and moves the row leaves focus on the row', async ({
  page,
}) => {
  const { row, order } = await open(page);
  await page.keyboard.press('Tab');
  await page.evaluate(() => (window as unknown as Hooks).retryAndSort('a'));

  expect(await order()).toBe('b c a');
  await expect(row).toBeFocused();
});

test('focus moved elsewhere between the updates stays there, and a removed row gives the list', async ({
  page,
}) => {
  const { retry, order } = await open(page);
  await retry.click();
  const elsewhere = page.locator('[data-row="b"]').getByRole('button', { name: 'Retry' });
  await elsewhere.focus();
  await sortRows(page);
  expect(await order()).toBe('b c a');
  await expect(elsewhere).toBeFocused();

  await page.evaluate(() => (window as unknown as Hooks).removeRow('b'));
  await expect(page.locator('.cinder-data-list')).toBeFocused();
});
