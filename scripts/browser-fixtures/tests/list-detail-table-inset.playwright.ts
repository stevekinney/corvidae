/// <reference lib="dom" />
/**
 * At tablet widths a table and its detail become one vertical ListDetail surface. The below-table
 * detail starts on the table header's logical inline edge, including in RTL; it must not retain
 * the wider split-pane prose inset (COR-2023).
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

type Alignment = {
  readonly keyEdge: number;
  readonly detailEdge: number;
  readonly layout: string | null;
};

async function alignment(page: import('@playwright/test').Page): Promise<Alignment> {
  return page.locator('.cinder-list-detail').evaluate((root) => {
    const header = root.querySelector('thead th');
    const detail = root.querySelector('.cinder-list-detail__detail-body h3');
    if (header === null || detail === null)
      throw new Error('Missing the table header or detail heading');
    const textEdge = (element: Element, edge: 'left' | 'right') => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect()[edge];
    };
    const direction = getComputedStyle(root).direction;
    const edge = direction === 'rtl' ? 'right' : 'left';
    return {
      keyEdge: textEdge(header, edge),
      detailEdge: textEdge(detail, edge),
      layout: root.getAttribute('data-cinder-layout'),
    };
  });
}

for (const direction of ['ltr', 'rtl'] as const) {
  test(`ListDetail aligns a below-table detail to the header in ${direction.toUpperCase()}`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 768, height: 900 });
    await page.goto(fixtureRoute('list-detail', { fixtureName: 'table-below-detail' }), {
      waitUntil: 'load',
    });
    await page.locator('thead th').first().waitFor();
    await page.locator('html').evaluate((element, value) => {
      element.setAttribute('dir', value);
    }, direction);

    const read = await alignment(page);
    expect(read.layout).toBe('below');
    expect(Math.abs(read.keyEdge - read.detailEdge)).toBeLessThanOrEqual(1);
  });
}
