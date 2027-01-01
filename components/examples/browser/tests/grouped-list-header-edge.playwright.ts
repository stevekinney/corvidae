import { openFixture } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-2768 AC3 and AC4: a GroupedList's header and footer are outside its surface, so their text
// starts on the surface's edge, which is the page edge, while the rows keep their 16px inset. In a
// right-to-left column the header ends on the surface's right edge, so the fix is logical.

type Edges = {
  groupLeft: number;
  groupRight: number;
  headerLeft: number;
  headerRight: number;
  footerLeft: number;
  titleLeft: number;
  titleRight: number;
  pageHeadingLeft: number | null;
};

async function edges(page: Page, testId: string): Promise<Edges> {
  return page.getByTestId(testId).evaluate((root): Edges => {
    const textBox = (selector: string) => {
      const element = root.querySelector<HTMLElement>(selector);
      if (element === null) throw new Error(`missing ${selector}`);
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          (node.textContent ?? '').trim() === ''
            ? NodeFilter.FILTER_SKIP
            : NodeFilter.FILTER_ACCEPT,
      });
      const node = walker.nextNode();
      if (node === null) throw new Error(`no text in ${selector}`);
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const group = root.querySelector<HTMLElement>('ul.cinder-grouped-list__group');
    if (group === null) throw new Error('missing group');
    const groupBox = group.getBoundingClientRect();
    const header = textBox('.cinder-grouped-list__header');
    const title = textBox('.cinder-grouped-list-item__title');
    const pageHeading = root.querySelector('.cinder-page-header__title');
    return {
      groupLeft: groupBox.left,
      groupRight: groupBox.right,
      headerLeft: header.left,
      headerRight: header.right,
      footerLeft: textBox('.cinder-grouped-list__footer').left,
      titleLeft: title.left,
      titleRight: title.right,
      pageHeadingLeft: pageHeading === null ? null : textBox('.cinder-page-header__title').left,
    };
  });
}

async function expectOnTheEdge(page: Page, width: number): Promise<void> {
  for (const testId of ['alone', 'in-page']) {
    const measured = await edges(page, testId);
    expect(Math.abs(measured.headerLeft - measured.groupLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(measured.footerLeft - measured.groupLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(measured.titleLeft - measured.groupLeft - 16)).toBeLessThanOrEqual(1);
    if (measured.pageHeadingLeft !== null) {
      expect(Math.abs(measured.headerLeft - measured.pageHeadingLeft)).toBeLessThanOrEqual(1);
    }
  }
  const rtl = await edges(page, 'rtl');
  expect(Math.abs(rtl.headerRight - rtl.groupRight)).toBeLessThanOrEqual(1);
  expect(Math.abs(rtl.groupRight - rtl.titleRight - 16)).toBeLessThanOrEqual(1);
  // A right-to-left row draws its chevron at the inline end, on the left, with the row's text at
  // least 12px clear of it (COR-2688): never on the text at the inline start.
  const chevrons = await page.getByTestId('rtl').evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>('.cinder-grouped-list-item')]
      .map((row) => {
        const icon = row.querySelector('.cinder-grouped-list-item__chevron svg');
        const title = row.querySelector('.cinder-grouped-list-item__title');
        if (icon === null || title === null) return null;
        const rowBox = row.getBoundingClientRect();
        const iconBox = icon.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(title);
        const textBox = range.getBoundingClientRect();
        return {
          iconRight: iconBox.right,
          rowCentre: rowBox.left + rowBox.width / 2,
          textLeft: textBox.left,
        };
      })
      .filter((row) => row !== null),
  );
  expect(chevrons.length).toBeGreaterThan(0);
  for (const chevron of chevrons) {
    expect(chevron.iconRight).toBeLessThan(chevron.rowCentre);
    expect(chevron.textLeft - chevron.iconRight).toBeGreaterThanOrEqual(12 - 1);
  }
  if (width === 320) {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
}

for (const width of [320, 1280] as const) {
  test(`the header and footer sit on the group edge at ${width}px`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(fixtureRoute('grouped-list-header-edge'), { waitUntil: 'load' });
    await expectOnTheEdge(page, width);
  });
}

test('under touch at 375px the header and footer sit on the group edge', async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    viewport: { width: 375, height: 900 },
  });
  try {
    const page = await context.newPage();
    await page.goto(fixtureRoute('grouped-list-header-edge'), { waitUntil: 'load' });
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    await expectOnTheEdge(page, 375);
  } finally {
    await context.close();
  }
});

// In a modal drawer the body is the same raised surface as the group, so the group's edge is
// invisible; the drawer hands the labels the rows' inset, and the header lines up with the row
// titles instead of with nothing (COR-2768 design review).
for (const width of [375, 1280] as const) {
  test(`in a modal drawer sheet the header lines up with the row titles at ${width}px`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await openFixture(page, 'drawer', { fixtureName: 'sheet-header-bar' });
    const sheet = page.locator('.cinder-drawer__body .cinder-grouped-list');
    await expect(sheet).toBeVisible();
    const lefts = await sheet.evaluate((root) => {
      const textLeft = (selector: string) => {
        const element = root.querySelector<HTMLElement>(selector);
        if (element === null) throw new Error(`missing ${selector}`);
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().left;
      };
      return {
        header: textLeft('.cinder-grouped-list__header'),
        title: textLeft('.cinder-grouped-list-item__title'),
      };
    });
    // Exact, not within 1px: a 1px border that a transparent edge still takes once slipped through.
    expect(Math.abs(lefts.header - lefts.title)).toBeLessThan(0.5);
  });

  // The white light page (COR-2697) edges a GroupedList group with the page hairline, but a modal
  // drawer is the surface, not the page: the group draws no hairline there, so the header that lines
  // up with the row text never sits inside a visible edge (owner decision, 2026-11-28).
  test(`in light, a group draws the page hairline on the page but none in a modal drawer at ${width}px`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    await openFixture(page, 'drawer', { fixtureName: 'sheet-header-bar' });
    await expect(page.locator('.cinder-drawer__body .cinder-grouped-list')).toBeVisible();
    const edges = await page.evaluate(() => {
      const alpha = (element: Element | null) => {
        if (element === null) throw new Error('missing group');
        // The page edge is drawn on the group's `::after` overlay, which takes no layout.
        const colour = getComputedStyle(element, '::after').borderTopColor;
        const parts = colour.match(/[\d.]+/g)?.map(Number) ?? [];
        return colour.startsWith('rgba') || colour.includes('/') ? (parts.at(-1) ?? 0) : 1;
      };
      return {
        sheet: alpha(document.querySelector('.cinder-drawer__body .cinder-grouped-list__group')),
        page: alpha(
          [...document.querySelectorAll('.cinder-grouped-list__group')].find(
            (group) => group.closest('.cinder-drawer') === null,
          ) ?? null,
        ),
      };
    });
    expect(edges.sheet).toBe(0);
    expect(edges.page).toBeGreaterThan(0);
  });

  // A non-modal drawer is a region of the page, not a surface over it, so its group keeps the page
  // hairline (design review round 2: no capture or test showed this case).
  test(`in light, a group in a non-modal drawer draws the page hairline at ${width}px`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    await openFixture(page, 'drawer', { fixtureName: 'non-modal-grouped' });
    const group = page.locator('.cinder-drawer__body .cinder-grouped-list__group');
    await expect(group).toBeVisible();
    const edge = await group.evaluate((element) => {
      const style = getComputedStyle(element, '::after');
      const colour = style.borderTopColor;
      const parts = colour.match(/[\d.]+/g)?.map(Number) ?? [];
      const alpha = colour.startsWith('rgba') || colour.includes('/') ? (parts.at(-1) ?? 0) : 1;
      return { alpha, width: Number.parseFloat(style.borderTopWidth) };
    });
    expect(edge.alpha).toBeGreaterThan(0);
    expect(edge.width).toBeGreaterThan(0);
  });

  // The group's edge shows here, so it sits as far from the panel's start as from its end.
  test(`a group in a non-modal drawer has equal room at both sides at ${width}px`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await openFixture(page, 'drawer', { fixtureName: 'non-modal-grouped' });
    const group = page.locator('.cinder-drawer__body .cinder-grouped-list__group');
    await expect(group).toBeVisible();
    const inset = await group.evaluate((element) => {
      const body = element.closest('.cinder-drawer__body')!.getBoundingClientRect();
      const edge = element.getBoundingClientRect();
      return { start: edge.left - body.left, end: body.right - edge.right };
    });
    expect(inset.start).toBeCloseTo(inset.end, 0);
  });
}

// The page edge takes no layout in either theme (COR-2697, design review round 1): a group's own box
// has no border, so a transparent edge in dark or in a modal drawer moves nothing.
for (const colorScheme of ['light', 'dark'] as const) {
  test(`in ${colorScheme}, a GroupedList group's own box has no border`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await page.goto(fixtureRoute('grouped-list-header-edge'), { waitUntil: 'load' });
    // `evaluateAll` does not wait, and the fixture mounts after window load.
    const listGroups = page.locator('.cinder-grouped-list__group');
    await listGroups.first().waitFor({ state: 'attached' });
    const widths = await listGroups.evaluateAll((groups) =>
      groups.map((group) => {
        const style = getComputedStyle(group);
        return [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ];
      }),
    );
    expect(widths.length).toBeGreaterThan(0);
    for (const sides of widths) expect(sides).toEqual(['0px', '0px', '0px', '0px']);
  });
}
