/// <reference lib="dom" />
/**
 * COR-3614: the "On now" pill follows its window's time range, so a live row's description starts
 * and wraps where every other row's does. happy-dom performs no layout, so it is measured here.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

async function open(page: Page, width: number) {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(fixtureRoute('week-schedule-live-pill'), { waitUntil: 'load' });
}

/** Every window of a schedule: its range, its pill and where its description's words are. */
function windowsOf(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((host) => {
    const textRect = (element: Element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node !== null) {
        const inPill = node.parentElement?.closest('.cinder-week-schedule__live') !== null;
        if (!inPill && node.textContent?.trim()) {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects()[0]!;
        }
        node = walker.nextNode();
      }
      return undefined;
    };
    const times = [...host.querySelectorAll('.cinder-week-schedule__times')];
    const descriptions = [...host.querySelectorAll('.cinder-week-schedule__description')];
    return times.map((element, index) => {
      const description = descriptions[index]!;
      const row = element.closest('li')!;
      const range = element.getBoundingClientRect();
      // The pill of this window is between this range and this description in reading order.
      const pill = [...row.querySelectorAll('.cinder-week-schedule__live')].find(
        (candidate) =>
          (element.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
          (candidate.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      );
      const words = textRect(description);
      return {
        range: range.toJSON() as DOMRect,
        rangeLines: element.getClientRects().length,
        rangeHeight: range.height,
        lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
        pill: pill?.getBoundingClientRect().toJSON() as DOMRect | undefined,
        pillInDescription: description.querySelector('.cinder-week-schedule__live') !== null,
        words: words?.toJSON() as DOMRect | undefined,
        descriptionHeight: description.getBoundingClientRect().height,
        overflow: row.scrollWidth - row.clientWidth,
        text: row.textContent.replaceAll(/\s+/g, ' ').trim(),
      };
    });
  });
}

/** `singles` in the fixture: the windows by position. Wed, at 2, is closed. */
const LIVE = [1, 3, 4] as const;

for (const testId of ['column', 'middle', 'wide', 'custom', 'full'] as const) {
  test(`in the ${testId} schedule the pill follows its range, not the description`, async ({
    page,
  }) => {
    await open(page, 1280);
    const windows = await windowsOf(page, testId);
    const live = testId === 'full' ? [1] : LIVE;
    expect(windows.flatMap((window, index) => (window.pill ? [index] : []))).toEqual([...live]);
    for (const window of windows) {
      expect(window.pillInDescription).toBe(false);
      expect(window.overflow).toBeLessThanOrEqual(0);
      expect(window.rangeHeight).toBeLessThan(window.lineHeight * 1.5);
    }
  });
}

test('a screen reader reads the pill after the time and before the description', async ({
  page,
}) => {
  await open(page, 1280);
  const windows = await windowsOf(page, 'full');
  expect(windows[1]!.text).toMatch(/3 to 6 pm On now ?Open studio/);
  const custom = await windowsOf(page, 'custom');
  expect(custom[1]!.text).toMatch(/2:00 pm – 8:00 pm Open ?Open studio/);
});

test('in a 358px column the live description starts and wraps like the others', async ({
  page,
}) => {
  await open(page, 1280);
  const windows = await windowsOf(page, 'column');
  const [plain, live, , bare, late] = windows;
  expect(live!.words!.left).toBeCloseTo(plain!.words!.left, 0);
  expect(late!.words!.left).toBeCloseTo(plain!.words!.left, 0);
  expect(live!.descriptionHeight).toBeCloseTo(plain!.descriptionHeight, 1);
  // A live window with no description still carries its pill.
  expect(bare!.words).toBeUndefined();
  expect(bare!.pill).toBeDefined();
});

test('in a wide schedule every description starts at one x, clear of the longest range', async ({
  page,
}) => {
  await open(page, 1280);
  const windows = await windowsOf(page, 'wide');
  const lefts = windows.flatMap((window) => (window.words ? [window.words.left] : []));
  for (const left of lefts) expect(left).toBeCloseTo(lefts[0]!, 0);
  for (const window of windows) {
    const end = Math.max(window.range.right, window.pill?.right ?? 0);
    expect(lefts[0]! - end).toBeGreaterThanOrEqual(8);
  }
  for (const index of LIVE) {
    const { range, pill } = windows[index]!;
    expect(pill!.left - range.right).toBeGreaterThanOrEqual(0);
    expect(pill!.left - range.right).toBeLessThanOrEqual(12);
    expect(pill!.top).toBeLessThan(range.bottom);
  }
});

test('where the column is tight the pill wraps below so the description keeps room', async ({
  page,
}) => {
  await open(page, 1280);
  const windows = await windowsOf(page, 'middle');
  const late = windows[4]!;
  expect(late.pill!.top).toBeGreaterThanOrEqual(late.range.bottom - 1);
  expect(late.pill!.left).toBeCloseTo(late.range.left, 0);
  const schedule = await page.getByTestId('middle').boundingBox();
  expect(schedule!.x + schedule!.width - late.words!.left).toBeGreaterThanOrEqual(128);
});

test('at 320px a long live range stays whole and its pill wraps below', async ({ page }) => {
  await open(page, 320);
  for (const testId of ['column', 'full'] as const) {
    for (const window of await windowsOf(page, testId)) {
      expect(window.overflow).toBeLessThanOrEqual(0);
      expect(window.rangeHeight).toBeLessThan(window.lineHeight * 1.5);
    }
  }
  const column = await windowsOf(page, 'column');
  const late = column[4]!;
  expect(late.pill!.top).toBeGreaterThanOrEqual(late.range.bottom - 1);
  expect(late.words!.top).toBeGreaterThanOrEqual(late.pill!.bottom - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('right to left the pill follows its range towards the left', async ({ page }) => {
  await open(page, 1280);
  const windows = await windowsOf(page, 'right-to-left');
  for (const index of LIVE) {
    const { range, pill } = windows[index]!;
    expect(pill!.right).toBeLessThanOrEqual(range.left);
    expect(range.left - pill!.right).toBeLessThanOrEqual(12);
  }
});

test('under forced colors the pill keeps a border', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page, 1280);
  const pill = page.getByTestId('full').locator('.cinder-week-schedule__live');
  await expect(pill).toHaveCSS('border-top-width', '1px');
  await expect(pill).toHaveCSS('border-top-style', 'solid');
});
