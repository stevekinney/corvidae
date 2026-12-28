/// <reference lib="dom" />
/**
 * On a touch screen the list's open handle and the divider beside it are both reached through
 * targets larger than what is drawn. The handle must not cover the divider's: the line and the 44px
 * square below the handle resize the list, a tap on the line does nothing, and only the handle
 * collapses the list. Read in a browser, since it is a matter of what is hit where.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const route = fixtureRoute('list-detail', { fixtureName: 'list-collapsible' });

async function open(page: Page, direction: 'ltr' | 'rtl', width: number) {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(route, { waitUntil: 'load' });
  await page.locator('.cinder-list-detail__toggle button').waitFor();
  await page.evaluate((value) => document.documentElement.setAttribute('dir', value), direction);
  await expect.poll(() => readOne(page, 'handleGap')).toBeGreaterThanOrEqual(0);
}

async function readOne(page: Page, key: 'handleGap' | 'listWidth') {
  const parts = await read(page);
  return parts[key];
}

/** Where the line, the handle and the list are, mirrored so "toward the list" is one sign. */
async function read(page: Page) {
  return page.locator('.cinder-list-detail').evaluate((root) => {
    const list = root.querySelector('.cinder-list-detail__list');
    const line = root.querySelector('.cinder-resizable-panels__handle');
    const button = root.querySelector('.cinder-list-detail__toggle button');
    if (list === null || line === null || button === null) throw new Error('Missing part');
    const lineBox = line.getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    const towardList = getComputedStyle(root).direction === 'rtl' ? 1 : -1;
    const x = lineBox.left + lineBox.width / 2;
    return {
      towardList,
      x,
      y: lineBox.top + lineBox.height / 2,
      listWidth: list.getBoundingClientRect().width,
      handle: {
        x: buttonBox.left + buttonBox.width / 2,
        y: buttonBox.top + buttonBox.height / 2,
      },
      /** From the line to the near edge of the handle. */
      handleGap:
        towardList === -1 ? lineBox.left - buttonBox.right : buttonBox.left - lineBox.right,
    };
  });
}

async function drag(page: Page, from: { x: number; y: number }, by: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by, from.y, { steps: 8 });
  await page.mouse.up();
}

function divider(): void {
  for (const direction of ['ltr', 'rtl'] as const) {
    for (const width of [1280, 768]) {
      test(`${direction} at ${width}: the line and the square below the handle resize the list`, async ({
        page,
      }) => {
        // Either way the width changes: `ResizablePanels` reads the pointer's x alone, so which way
        // it goes is its business. Each drag opens the page afresh: WebKit keeps the text a drag
        // selected, and the next press would drag that instead.
        for (const [name, offset] of [
          ['the middle of the line', { x: 0, y: 0 }],
          ['the square below the handle', { x: 16, y: 44 }],
        ] as const) {
          await open(page, direction, width);
          const before = await read(page);
          await drag(
            page,
            { x: before.x + before.towardList * offset.x, y: before.y + offset.y },
            before.towardList * 24,
          );
          await expect
            .poll(
              async () => {
                const width = await readOne(page, 'listWidth');
                return Math.abs(width - before.listWidth);
              },
              { message: name },
            )
            .toBeGreaterThan(8);
          await expect(page.locator('.cinder-list-detail')).not.toHaveAttribute(
            'data-cinder-list-collapsed',
          );
        }
      });

      test(`${direction} at ${width}: a tap on the line does nothing, one on the handle collapses`, async ({
        page,
      }) => {
        await open(page, direction, width);
        const before = await read(page);
        await page.touchscreen.tap(before.x, before.y);
        await expect(page.locator('.cinder-list-detail')).not.toHaveAttribute(
          'data-cinder-list-collapsed',
        );
        expect(await readOne(page, 'listWidth')).toBe(before.listWidth);
        // The far edge of the handle's 44px target, past what is drawn.
        await page.touchscreen.tap(before.handle.x + before.towardList * 20, before.handle.y);
        await expect(page.locator('.cinder-list-detail')).toHaveAttribute(
          'data-cinder-list-collapsed',
        );
      });
    }
  }
}

test.describe('ListDetail divider beside its handle, a finger', () => {
  test.use({ hasTouch: true });
  divider();
});

// A laptop with a touch screen: the mouse is the primary pointer and a finger is another. Only
// Chromium can be told it is one.
test('a mouse with a touch screen keeps the divider beside the handle', async ({
  playwright,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium takes the pointer types as settings.');
  if (!baseURL) throw new Error('The fixture base URL is required.');
  await using browser = await playwright.chromium.launch({
    headless: true,
    args: [
      '--blink-settings=primaryPointerType=4,availablePointerTypes=6,primaryHoverType=2,availableHoverTypes=2',
    ],
  });
  const page = await browser.newPage({ baseURL });
  await open(page, 'ltr', 1280);
  expect(
    await page.evaluate(() => [
      matchMedia('(pointer: fine)').matches,
      matchMedia('(any-pointer: coarse)').matches,
    ]),
  ).toEqual([true, true]);
  const before = await read(page);
  await drag(page, { x: before.x - 16, y: before.y + 44 }, -24);
  await expect.poll(() => readOne(page, 'listWidth')).toBeLessThan(before.listWidth - 8);
  const resized = await read(page);
  await page.mouse.click(resized.x, resized.y);
  await expect(page.locator('.cinder-list-detail')).not.toHaveAttribute(
    'data-cinder-list-collapsed',
  );
  await page.mouse.click(resized.handle.x, resized.handle.y);
  await expect(page.locator('.cinder-list-detail')).toHaveAttribute('data-cinder-list-collapsed');
});
