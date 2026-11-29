/// <reference lib="dom" />
/**
 * COR-2817: the Filter menu removes an applied filter in one tap, and a folded toggle is one
 * checkbox row. The `?menuRows=1` section of the `filter-bar` fixture holds a narrow bar, whose
 * menu holds every facet, and a bar in a 600px column that folds a toggle into its menu at 768px.
 * Both remove a filter for real, in the fixture's own state.
 */
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

const ROUTE = `${fixtureRoute('filter-bar')}&menuRows=1`;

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

function narrowBar(page: Page): Locator {
  return page.getByRole('search', { name: 'Menu rows, narrow' });
}

function columnBar(page: Page): Locator {
  return page.getByRole('search', { name: 'Menu rows, in a column' });
}

/** Opens the bar's Filter menu and returns it. */
async function openMenu(page: Page, bar: Locator): Promise<Locator> {
  await bar.locator('.cinder-filter-bar__menu-button').click();
  const menu = page.locator('.cinder-filter-bar__menu');
  await expect(menu).toBeVisible();
  return menu;
}

/** What each row of the menu is named, in the order the menu draws them. */
async function rowNames(menu: Locator): Promise<string[]> {
  return menu.locator('.cinder-filter-bar__menu-section').evaluateAll((sections) =>
    sections.flatMap((section) => {
      const named = section.querySelector(
        '.cinder-filter-bar__menu-label, .cinder-filter-bar__menu-check',
      );
      return named === null ? [] : [(named.textContent ?? '').replaceAll(/\s+/gu, ' ').trim()];
    }),
  );
}

const APPLIED_ROWS = [
  'Remove filter: Status: Failed',
  'Remove filter: Region: Europe',
  'Remove filter: Workflow ID: wf_1',
  'Remove filter: Updated: Last 24 hours',
] as const;

test('at 375px with touch each applied row has a remove button whose 44px target works, and one press removes the filter', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 375, true);
  try {
    const bar = narrowBar(page);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'narrow');
    const menu = await openMenu(page, bar);

    for (const name of APPLIED_ROWS) {
      const button = menu.getByRole('button', { name, exact: true });
      await expect(button).toBeVisible();
      const reached = await button.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        return [y - 20, y, y + 20].map((at) => document.elementFromPoint(x, at) === element);
      });
      expect(reached, `${name} is reached 20px above and below its centre`).toEqual([
        true,
        true,
        true,
      ]);
    }
    // A toggle's checkbox is its control, so it draws no remove button.
    expect(await menu.locator('.cinder-filter-bar__chip-remove').count()).toBe(APPLIED_ROWS.length);

    const statusRow = menu.locator('.cinder-filter-bar__menu-section', {
      has: page.locator('.cinder-filter-bar__menu-label', { hasText: /^Status$/u }),
    });
    await expect(statusRow.locator('.cinder-filter-bar__menu-value')).toHaveText('Failed');
    await menu.getByRole('button', { name: 'Remove filter: Status: Failed', exact: true }).click();
    await expect(
      menu.getByRole('button', { name: 'Remove filter: Status: Failed', exact: true }),
    ).toHaveCount(0);
    await expect(statusRow.locator('.cinder-filter-bar__menu-value')).toHaveCount(0);
    // Focus did not fall to the page.
    const focus = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        onBody: active === document.body,
        inMenuOrBar:
          active?.closest('.cinder-filter-bar__menu') != null ||
          active?.closest('.cinder-filter-bar') != null,
      };
    });
    expect(focus).toEqual({ onBody: false, inMenuOrBar: true });
  } finally {
    await close();
  }
});

test('at 320px with touch the open menu holds every row and button without scrolling sideways', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 320, true);
  try {
    const menu = await openMenu(page, narrowBar(page));
    const measured = await menu.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        sideways: element.scrollWidth - element.clientWidth,
        outside: [...element.querySelectorAll<HTMLElement>('.cinder-filter-bar__chip-remove')]
          .map((button) => button.getBoundingClientRect())
          .filter((rect) => rect.left < box.left - 1 || rect.right > box.right + 1).length,
        buttons: element.querySelectorAll('.cinder-filter-bar__chip-remove').length,
      };
    });
    expect(measured.buttons).toBe(APPLIED_ROWS.length);
    expect(measured.sideways).toBeLessThanOrEqual(0);
    expect(measured.outside).toBe(0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await close();
  }
});

test('at 768px a folded toggle is one checkbox row of the menu, with no section opened first', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 768, false);
  try {
    const bar = columnBar(page);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
    await expect(bar.locator('.cinder-filter-bar__toggle')).toHaveCount(0);
    const menu = await openMenu(page, bar);
    const row = menu.locator('.cinder-filter-bar__menu-check', { hasText: 'Missed runs' });
    await expect(row).toBeVisible();
    await expect(row.locator('[aria-expanded], [aria-controls]')).toHaveCount(0);
    await row.getByRole('checkbox').check();
    // One click changed the bar's applied filters: the toggle is on, so it is a chip in the row.
    await expect(bar.locator('.cinder-filter-bar__toggle[aria-pressed="true"]')).toBeVisible();
  } finally {
    await close();
  }
});

test('each applied filter is named once, in the order of the facets and then the filters no facet draws', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 375, true);
  try {
    const menu = await openMenu(page, narrowBar(page));
    const names = await rowNames(menu);
    expect(names.filter((name) => name === 'Workflow ID')).toHaveLength(1);
    expect(names.filter((name) => name === 'Updated')).toHaveLength(1);
    expect(names).toEqual(['Status', 'Type', 'Region', 'Missed runs', 'Workflow ID', 'Updated']);
  } finally {
    await close();
  }
});

// The remove button sits beside the row button: it adds a control to a row, never a line. An
// applied row is as tall as one with no value, measured on one fine pointer.
test('at 1280px with a fine pointer an applied row is as tall as a row with no value', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 1280, false);
  try {
    const menu = await openMenu(page, narrowBar(page));
    const heights = await menu.evaluate((element) => {
      const heightOf = (label: string): number => {
        const row = [...element.querySelectorAll<HTMLElement>('.cinder-filter-bar__menu-section')]
          .find(
            (section) =>
              section.querySelector('.cinder-filter-bar__menu-label')?.textContent === label,
          )
          ?.querySelector<HTMLElement>('.cinder-filter-bar__menu-row');
        if (row == null) throw new Error(`no row for ${label}`);
        return row.getBoundingClientRect().height;
      };
      return { applied: heightOf('Status'), empty: heightOf('Type') };
    });
    expect(Math.abs(heights.applied - heights.empty)).toBeLessThanOrEqual(0.5);
  } finally {
    await close();
  }
});
