/// <reference lib="dom" />
/**
 * COR-2815: `appliedPlacement="leading"` draws the applied filters first, in the order of
 * `appliedFilters`, then the add chips, then the select and custom facets. The `?appliedFirst=1`
 * section of the `filter-bar` fixture holds two bars with the same content: one wide (1100px), one
 * in a 600px column whose `foldOrder` puts Started first.
 */
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const ROUTE = fixtureRoute('filter-bar');

async function openFixture(
  browser: Browser,
  width: number,
  touch: boolean,
  appliedFirst = true,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    hasTouch: touch,
    isMobile: touch,
  });
  const page = await context.newPage();
  await page.goto(appliedFirst ? `${ROUTE}&appliedFirst=1` : ROUTE, { waitUntil: 'load' });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return { page, close: () => context.close() };
}

function wideBar(page: Page): Locator {
  return page.getByRole('search', { name: 'Applied filters first, wide' });
}

function columnBar(page: Page): Locator {
  return page.getByRole('search', { name: 'Applied filters first, in a column' });
}

async function leftEdge(control: Locator): Promise<number> {
  const box = await control.boundingBox();
  if (box === null) throw new Error('The control drew no box');
  return box.x;
}

async function expectIncreasing(controls: readonly Locator[]): Promise<void> {
  const edges: number[] = [];
  for (const control of controls) edges.push(await leftEdge(control));
  for (const [index, edge] of edges.entries()) {
    if (index === 0) continue;
    expect(
      edge,
      `control ${String(index)} sits after control ${String(index - 1)}`,
    ).toBeGreaterThan(edges[index - 1]!);
  }
}

/** A chip's trigger in the row, by its exact accessible name: "Type: Chat", or "Kind" while it waits. */
function chip(bar: Locator, name: string): Locator {
  return bar.locator('.cinder-filter-bar__row').getByRole('button', { name, exact: true }).first();
}

async function rowOverflow(bar: Locator): Promise<number> {
  return bar.evaluate((element) => {
    const row = element.querySelector<HTMLElement>('.cinder-filter-bar__row');
    if (row === null) throw new Error('The bar drew no row');
    return row.scrollWidth - row.clientWidth;
  });
}

/** What the row holds, left to right, so an overflow names the part that causes it. */
async function rowDetail(bar: Locator): Promise<string> {
  return bar.evaluate((element) => {
    const row = element.querySelector<HTMLElement>('.cinder-filter-bar__row');
    if (row === null) return 'no row';
    const box = row.getBoundingClientRect();
    // A wrapper that is `display: contents` has no box, so the row's laid-out items are found by
    // walking down through such wrappers.
    const items: Element[] = [];
    const collect = (parent: Element) => {
      for (const child of parent.children) {
        if (getComputedStyle(child).display === 'contents') collect(child);
        else items.push(child);
      }
    };
    collect(row);
    const parts = items.map((child) => {
      const rect = child.getBoundingClientRect();
      const first = child.getAttribute('class')?.split(' ')[0] ?? '';
      return `${child.tagName.toLowerCase()}.${first} ${Math.round(rect.left - box.left)}..${Math.round(rect.right - box.left)} x ${Math.round(rect.top - box.top)}`;
    });
    return `row ${Math.round(box.width)}w, scroll ${row.scrollWidth}: ${parts.join(', ')}`;
  });
}

test('at 1280px the wide bar reads Type, Status, Kind, Started, Workflow ID, with no overflow', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 1280, false);
  try {
    const bar = wideBar(page);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    await expect(bar).toHaveAttribute('data-cinder-applied-placement', 'leading');
    await expectIncreasing([
      chip(bar, 'Type: Chat'),
      chip(bar, 'Status: Failed'),
      chip(bar, 'Kind'),
      bar.locator('.cinder-filter-bar__toggle', { hasText: 'Started' }),
      page.getByTestId('applied-first-wide-workflow-id'),
    ]);
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
  } finally {
    await close();
  }
});

test('at 768px the column bar folds Started into the Filter menu and keeps the applied chips in order', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 768, false);
  try {
    const bar = columnBar(page);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'medium');
    await expect(bar.locator('.cinder-filter-bar__row .cinder-filter-bar__toggle')).toHaveCount(0);
    await expect(bar).toHaveAttribute('data-cinder-folded', /^[1-9]/u);
    await expect(bar.locator('.cinder-filter-bar__menu-button')).toBeVisible();
    await bar.locator('.cinder-filter-bar__menu-button').click();
    const menu = page.locator('.cinder-filter-bar__menu');
    await expect(menu.getByRole('checkbox', { name: 'Started', exact: true })).toBeVisible();
    await expectIncreasing([chip(bar, 'Type: Chat'), chip(bar, 'Status: Failed')]);
    expect(await rowOverflow(bar)).toBeLessThanOrEqual(0);
  } finally {
    await close();
  }
});

for (const width of [375, 320]) {
  test(`at ${String(width)}px with touch both bars are narrow and neither overflows`, async ({
    browser,
  }) => {
    const { page, close } = await openFixture(browser, width, true);
    try {
      for (const bar of [wideBar(page), columnBar(page)]) {
        await expect(bar).toHaveAttribute('data-cinder-applied-placement', 'leading');
        await expect(bar).toHaveAttribute('data-cinder-layout', 'narrow');
        expect(await rowOverflow(bar), await rowDetail(bar)).toBeLessThanOrEqual(0);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    } finally {
      await close();
    }
  });
}

test('a chip that gains a value keeps its popover, and a removal puts focus on the add chip that takes its place', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 1280, false);
  try {
    const bar = wideBar(page);
    await expect(bar).toHaveAttribute('data-cinder-layout', 'wide');
    const trigger = bar.getByRole('button', { name: 'Kind', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Kind' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('checkbox', { name: /Fact/u }).check();

    await expect(dialog).toBeVisible();
    const applied = bar.getByRole('button', { name: 'Kind: Fact', exact: true });
    await expect(applied).toHaveAttribute('aria-expanded', 'true');
    // Where appliedFilters puts it: after Status, before Started.
    await expectIncreasing([
      chip(bar, 'Status: Failed'),
      chip(bar, 'Kind: Fact'),
      bar.locator('.cinder-filter-bar__toggle', { hasText: 'Started' }),
    ]);

    await page.keyboard.press('Escape');
    await bar.getByRole('button', { name: 'Remove filter: Status: Failed' }).click();
    await expect(bar.getByRole('button', { name: 'Status', exact: true })).toBeFocused();
  } finally {
    await close();
  }
});

// The default order stays row 53i's. The existing section holds no prop: its applied chips follow
// each other in `facets` order, as they did before the prop existed.
test('without the prop the fold-order section keeps its applied chips after the add chips', async ({
  browser,
}) => {
  const { page, close } = await openFixture(browser, 768, false, false);
  try {
    const bar = page.getByRole('search', { name: 'Run filters with chips folded in order' });
    await expect(bar).not.toHaveAttribute('data-cinder-applied-placement', /.*/u);
    // Rendered on efa40afc17 at 768px with a fine pointer and the same unprefixed fixture.
    const pinnedChipEdges = [
      { name: 'Started by: Chats', left: 244.1875 },
      { name: 'Agent: Tool runner', left: 398.96875 },
    ];
    for (const { name, left } of pinnedChipEdges) {
      expect(Math.abs((await leftEdge(chip(bar, name))) - left), name).toBeLessThanOrEqual(1);
    }
  } finally {
    await close();
  }
});
