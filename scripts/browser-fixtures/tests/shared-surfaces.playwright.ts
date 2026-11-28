import { expect, test, type Browser, type Page } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

// The 2026-11-28 design review of the Sorter boards, built from real Cinder markup: parts that sit
// together share one surface, one text edge and one centre line, and phone controls are drawn
// compact while only their hit area grows. Each describe block holds one finding.

const ROUTE = fixtureRoute('shared-surfaces');

async function openAt(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(ROUTE, { waitUntil: 'load' });
}

async function withTouch<T>(browser: Browser, run: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    viewport: { width: 375, height: 900 },
  });
  try {
    const page = await context.newPage();
    await page.goto(ROUTE, { waitUntil: 'load' });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    return await run(page);
  } finally {
    await context.close();
  }
}

/** The left edge of the first text in an element, which is what a reader lines up. */
function textLeft(page: Page, selector: string): Promise<number> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          (node.textContent ?? '').trim() === ''
            ? NodeFilter.FILTER_SKIP
            : NodeFilter.FILTER_ACCEPT,
      });
      const node = walker.nextNode();
      if (node === null) throw new Error('no text');
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().left;
    });
}

type BarButtons = { heights: number[]; hitHeights: number[]; painted: number };

function barButtons(page: Page): Promise<BarButtons> {
  return page.getByTestId('docked-bar').evaluate((root): BarButtons => {
    const buttons = [
      ...root.querySelectorAll<HTMLElement>('.cinder-docked-action-bar .cinder-button'),
    ];
    const probe = document.createElement('div');
    probe.style.blockSize = 'var(--_cinder-painted-height-md)';
    document.body.append(probe);
    const painted = probe.getBoundingClientRect().height;
    probe.remove();
    return {
      heights: buttons.map((button) => button.getBoundingClientRect().height),
      hitHeights: buttons.map((button) => {
        const before = getComputedStyle(button, '::before');
        const height = button.getBoundingClientRect().height;
        if (before.position !== 'absolute') return height;
        return height - parseFloat(before.top) - parseFloat(before.bottom);
      }),
      painted,
    };
  });
}

test.describe('DockedActionBar', () => {
  test('its text shares the list text edge at 1280px', async ({ page }) => {
    await openAt(page, 1280);
    const bar = await textLeft(page, '[data-testid="docked-bar-text"]');
    const list = await textLeft(
      page,
      '[data-testid="docked-bar"] .cinder-grouped-list-item__title',
    );
    expect(Math.abs(bar - list)).toBeLessThanOrEqual(1);
  });

  test('a narrow bar under a mouse keeps compact buttons', async ({ page }) => {
    await openAt(page, 375);
    const measured = await barButtons(page);
    for (const height of measured.heights) expect(height).toBeCloseTo(measured.painted, 0);
  });

  test('under touch the buttons are drawn compact and only their hit area reaches 44px', async ({
    browser,
  }) => {
    await withTouch(browser, async (page) => {
      const measured = await barButtons(page);
      for (const height of measured.heights) expect(height).toBeLessThan(44);
      for (const hit of measured.hitHeights) expect(hit).toBeGreaterThanOrEqual(44);
    });
  });

  test('below 40rem the content stacks above the actions', async ({ page }) => {
    await openAt(page, 600);
    const [content, actions] = await Promise.all([
      page.locator('[data-testid="docked-bar"] .cinder-docked-action-bar__content').boundingBox(),
      page.locator('[data-testid="docked-bar"] .cinder-docked-action-bar__actions').boundingBox(),
    ]);
    expect(content).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(content!.y + content!.height).toBeLessThanOrEqual(actions!.y + 1);
  });

  test('at 1280px the content and actions share one row', async ({ page }) => {
    await openAt(page, 1280);
    const [content, actions] = await Promise.all([
      page.locator('[data-testid="docked-bar"] .cinder-docked-action-bar__content').boundingBox(),
      page.locator('[data-testid="docked-bar"] .cinder-docked-action-bar__actions').boundingBox(),
    ]);
    expect(
      Math.abs(content!.y + content!.height / 2 - (actions!.y + actions!.height / 2)),
    ).toBeLessThanOrEqual(1);
  });
});

/** How many average characters wide an element's widest line is. */
function measureInCharacters(page: Page, selector: string): Promise<number> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const probe = document.createElement('span');
      probe.textContent = '0';
      probe.style.font = getComputedStyle(element).font;
      probe.style.position = 'absolute';
      document.body.append(probe);
      const zero = probe.getBoundingClientRect().width;
      probe.remove();
      return element.getBoundingClientRect().width / zero;
    });
}

test.describe('Measure', () => {
  test('a PageHeader description and a GroupedListItem subtitle stop at about 70ch at 1920px', async ({
    page,
  }) => {
    await openAt(page, 1920);
    for (const selector of [
      '[data-testid="measure"] .cinder-page-header__description',
      '[data-testid="measure"] .cinder-grouped-list-item__subtitle',
    ]) {
      expect(await measureInCharacters(page, selector)).toBeLessThanOrEqual(70.5);
    }
  });
});
