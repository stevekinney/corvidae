import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3558 AC4: a wrapped AppBar title shows in full at 320px; unset, it is cut on one line.

function measure(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((root) => {
    const bar = root.querySelector<HTMLElement>('.cinder-app-bar')!;
    const title = root.querySelector<HTMLElement>('.cinder-app-bar__title-text')!;
    return {
      lines: Math.round(title.offsetHeight / Number.parseFloat(getComputedStyle(title).lineHeight)),
      hiddenWidth: title.scrollWidth - title.clientWidth,
      barOverflow: bar.scrollWidth - bar.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      above: title.getBoundingClientRect().top - bar.getBoundingClientRect().top,
      below: bar.getBoundingClientRect().bottom - title.getBoundingClientRect().bottom,
    };
  });
}

test('at 320px a wrapped title shows in full, and an unwrapped one is cut on one line', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 320, height: 640 });
  await page.goto(fixtureRoute('app-bar-title-wrap'), { waitUntil: 'load' });
  const wrapped = await measure(page, 'wrapped');
  expect(wrapped.lines).toBeGreaterThan(1);
  expect(wrapped.hiddenWidth).toBeLessThanOrEqual(0);
  expect(wrapped.barOverflow).toBeLessThanOrEqual(0);
  expect(wrapped.pageOverflow).toBeLessThanOrEqual(0);
  expect(wrapped.above).toBeGreaterThanOrEqual(8);
  expect(wrapped.below).toBeGreaterThanOrEqual(8);
  const cut = await measure(page, 'cut');
  expect(cut.lines).toBe(1);
  expect(cut.hiddenWidth).toBeGreaterThan(0);
});
