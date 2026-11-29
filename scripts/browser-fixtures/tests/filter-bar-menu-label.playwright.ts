/// <reference lib="dom" />
/**
 * COR-2819: `menuLabel` names the Filter menu button visibly, in both forms. The `?menuLabel=1`
 * section of the `filter-bar` fixture holds two bars with the same eight chips, in a column that is
 * 100% wide up to 600px: the first leaves the button as it is (an icon alone in the medium form),
 * the second names it "Add filter" and has one filter applied.
 */
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

const ROUTE = `${fixtureRoute('filter-bar')}&menuLabel=1`;

async function openFixture(
  browser: Browser,
  width: number,
  touch: boolean,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    hasTouch: touch,
    isMobile: touch,
  });
  const page = await context.newPage();
  await page.goto(ROUTE, { waitUntil: 'load' });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return { page, close: () => context.close() };
}

function unsetBar(page: Page): Locator {
  return page.getByRole('search', { name: 'Menu label, unset' });
}

function labelledBar(page: Page): Locator {
  return page.getByRole('search', { name: 'Menu label, Add filter' });
}

function menuButton(bar: Locator): Locator {
  return bar.locator('.cinder-filter-bar__menu-button');
}

/** What the button shows: its text with the aria-hidden count left in, as a sighted person reads it. */
async function visibleText(button: Locator): Promise<string> {
  return button.evaluate((element) =>
    (element as HTMLElement).innerText.replaceAll(/\s+/gu, ' ').trim(),
  );
}

for (const width of [768, 1280]) {
  test(`at ${String(width)}px both bars are the medium form, and only the second names its button`, async ({
    browser,
  }) => {
    const { page, close } = await openFixture(browser, width, false);
    try {
      const unset = unsetBar(page);
      const labelled = labelledBar(page);
      await expect(unset).toHaveAttribute('data-cinder-layout', 'medium');
      await expect(labelled).toHaveAttribute('data-cinder-layout', 'medium');

      const named = labelled.getByRole('button', { name: 'Add filter, 1 applied', exact: true });
      await expect(named).toBeVisible();
      expect(await visibleText(named)).toContain('Add filter');
      const count = labelled.locator('.cinder-filter-bar__menu-count');
      await expect(count).toBeVisible();
      await expect(count).toHaveText('1');
      await expect(count).toHaveAttribute('aria-hidden', 'true');

      const plain = unset.getByRole('button', { name: 'Filter', exact: true });
      await expect(plain).toBeVisible();
      expect(await visibleText(plain)).toBe('');
    } finally {
      await close();
    }
  });
}

test('at 375px with touch both bars are narrow, and the second reads "Add filter"', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 375, true);
  try {
    await expect(unsetBar(page)).toHaveAttribute('data-cinder-layout', 'narrow');
    await expect(labelledBar(page)).toHaveAttribute('data-cinder-layout', 'narrow');
    expect(await visibleText(menuButton(labelledBar(page)))).toContain('Add filter');
    expect(await visibleText(menuButton(unsetBar(page)))).toContain('Filter');
  } finally {
    await close();
  }
});

test('at 320px with touch nothing overflows, and the labelled button is inside its bar', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 320, true);
  try {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const bar = await labelledBar(page).boundingBox();
    const button = await menuButton(labelledBar(page)).boundingBox();
    expect(bar).not.toBeNull();
    expect(button).not.toBeNull();
    expect(button!.x).toBeGreaterThanOrEqual(bar!.x - 1);
    expect(button!.x + button!.width).toBeLessThanOrEqual(bar!.x + bar!.width + 1);
    expect(button!.y).toBeGreaterThanOrEqual(bar!.y - 1);
    expect(button!.y + button!.height).toBeLessThanOrEqual(bar!.y + bar!.height + 1);
  } finally {
    await close();
  }
});

test('at 375px with touch the labelled button is reached at its centre and 20px above and below it', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 375, true);
  try {
    const button = menuButton(labelledBar(page));
    await button.scrollIntoViewIfNeeded();
    const reached = await button.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return [y - 20, y, y + 20].map((at) => {
        const found = document.elementFromPoint(x, at);
        return found !== null && element.contains(found);
      });
    });
    expect(reached).toEqual([true, true, true]);
  } finally {
    await close();
  }
});
