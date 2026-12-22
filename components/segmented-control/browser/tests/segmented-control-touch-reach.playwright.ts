/// <reference lib="dom" />
import { expect, test, type Locator, type Page } from '@playwright/test';

import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// Controller-hosted measurements from efa40afc174169002cb7e2176f156f824182b688
// with the same touchReach fixture. Control origins and sizes are viewport coordinates.
// Option origins are relative to the strip so the geometry pins are shared across viewports.
// At 375px the historical lower 20px probe missed both attached sizes. Sampled spans were
// 39px for attached sm and 41px for attached md and detached md.
const BASELINE = [
  {
    key: 'attached-sm',
    top: { 375: 68.875, 1280: 83.5 },
    size: [180.421875, 28],
    options: [
      [1, 1, 64.265625, 26],
      [65.265625, 1, 62.828125, 26],
      [128.09375, 1, 51.328125, 26],
    ],
  },
  {
    key: 'attached-md',
    top: { 375: 212.375, 1280: 227 },
    size: [189.265625, 32],
    options: [
      [1, 1, 67.609375, 30],
      [68.609375, 1, 66.0625, 30],
      [134.671875, 1, 53.59375, 30],
    ],
  },
  {
    key: 'navigation',
    top: { 375: 359.875, 1280: 374.5 },
    size: [378.25, 28],
    options: [
      [1, 1, 46.296875, 26],
      [47.296875, 1, 60.1875, 26],
      [107.484375, 1, 58.734375, 26],
      [166.21875, 1, 77.953125, 26],
      [244.171875, 1, 70.734375, 26],
      [314.90625, 1, 62.34375, 26],
    ],
  },
  {
    key: 'tablist',
    top: { 375: 503.375, 1280: 518 },
    size: [187.265625, 30],
    options: [
      [0, 0, 67.609375, 30],
      [67.609375, 0, 66.0625, 30],
      [133.671875, 0, 53.59375, 30],
    ],
  },
  {
    key: 'detached-md',
    top: { 375: 648.875, 1280: 663.5 },
    size: [177.265625, 32],
    options: [
      [0, 0, 61.609375, 32],
      [65.609375, 0, 60.0625, 32],
      [129.671875, 0, 47.59375, 32],
    ],
  },
] as const;

const LEFT = { 375: 9.375, 1280: 24 };
const FINE_POINTER_BOX = { paddingBlock: '3px', marginBlock: '-3px', overflow: 'auto' };
const TOLERANCE = 0.5;
const BUTTON_HEIGHT = 24;
const GAP = 8;
// The historical strip origins include a regular caption (13px at 1.5, then an 8px gap).
// Toolbar density uses FormField's 12px snug caption and 6px gap. Its shorter label
// moves the strip and everything below it without changing any hit area or option size.
const REGULAR_CAPTION = 13 * 1.5 + GAP;
const TOOLBAR_CAPTION = 12 * 1.3 + 6;
// Two pixels inside the 44px hit area.
const PROBE = 20;

async function openReach(page: Page): Promise<void> {
  await page.goto(`${fixtureRoute('segmented-control')}&touchReach=1`, { waitUntil: 'load' });
  await page.getByTestId('touch-reach').waitFor({ state: 'visible' });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function hitAt(option: Locator, offset: number): Promise<boolean> {
  return option.evaluate((element, offsetY) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2 + offsetY);
    return element.contains(hit);
  }, offset);
}

function expectGeometry(actual: number[], expected: readonly number[], label: string): void {
  expect(actual).toHaveLength(expected.length);
  for (const [index, value] of expected.entries()) {
    expect(Math.abs(actual[index]! - value), `${label} coordinate ${index}`).toBeLessThanOrEqual(
      TOLERANCE,
    );
  }
}

async function expectLayout(page: Page, width: 375 | 1280): Promise<void> {
  let captionShift = 0;
  for (const { key, top, size, options } of BASELINE) {
    const toolbar = key === 'navigation';
    const caption = toolbar ? TOOLBAR_CAPTION : REGULAR_CAPTION;
    captionShift += caption - REGULAR_CAPTION;
    const stripTop = top[width] + captionShift;
    const read = await page.getByTestId(`reach-${key}`).evaluate((column) => {
      const strip = column.querySelector('.cinder-segmented-control');
      const container = column.querySelector('.cinder-segmented-control-container');
      const buttons = column.querySelectorAll('.cinder-button');
      const before = buttons[0]?.getBoundingClientRect();
      const after = buttons[1]?.getBoundingClientRect();
      const label = column
        .querySelector('.cinder-segmented-control-label')
        ?.getBoundingClientRect();
      if (!strip || !container || !before || !after || !label)
        throw new Error('Incomplete touch reach fixture');
      const box = strip.getBoundingClientRect();
      const { paddingBlock, marginBlock, overflow } = getComputedStyle(container);
      return {
        control: [box.x, box.y, box.width, box.height],
        options: Array.from(
          strip.querySelectorAll('.cinder-segmented-control-option'),
          (option) => {
            const rect = option.getBoundingClientRect();
            return [rect.x - box.x, rect.y - box.y, rect.width, rect.height];
          },
        ),
        neighbours: [
          before.height,
          after.height,
          label.top - before.bottom,
          box.top - label.bottom,
          box.top - before.bottom,
          after.top,
        ],
        computed: { paddingBlock, marginBlock, overflow },
      };
    });

    const at = `${width}px ${key}`;
    expectGeometry(read.control, [LEFT[width], stripTop, ...size], at);
    expect(read.options).toHaveLength(options.length);
    for (const [index, rect] of options.entries()) {
      expectGeometry(read.options[index]!, rect, `${at} option ${index}`);
    }
    expectGeometry(
      read.neighbours,
      [
        BUTTON_HEIGHT,
        BUTTON_HEIGHT,
        GAP,
        toolbar ? 6 : GAP,
        GAP + caption,
        stripTop + size[1] + GAP,
      ],
      `${at} neighbouring Buttons`,
    );
    if (width === 1280) expect(read.computed, at).toEqual(FINE_POINTER_BOX);
  }
}

test.describe('at 375px with touch', () => {
  test.use({
    viewport: { width: 375, height: 900 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });

  test('the centre and both edges of each option’s touch target hit the option', async ({
    page,
  }) => {
    await openReach(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    for (const { key, options: expectedOptions } of BASELINE) {
      const options = page.locator(`#reach-${key} .cinder-segmented-control-option`);
      await expect(options).toHaveCount(expectedOptions.length);
      for (const index of [0, Math.floor(expectedOptions.length / 2), expectedOptions.length - 1]) {
        const option = options.nth(index);
        if (key === 'tablist' && index === 0) {
          await expect(option).toHaveAttribute('aria-selected', 'true');
          continue;
        }
        await option.scrollIntoViewIfNeeded();
        for (const offset of [-PROBE, 0, PROBE]) {
          expect
            .soft(await hitAt(option, offset), `${key} option ${index} at ${offset}px`)
            .toBe(true);
        }
      }
    }
  });

  test('tapping below the painted radio option selects it', async ({ page }) => {
    await openReach(page);
    for (const key of ['attached-sm', 'attached-md', 'detached-md']) {
      const option = page.getByTestId(`reach-${key}`).getByRole('radio', { name: 'Paused' });
      await expect(option).toHaveAttribute('aria-checked', 'false');
      await option.scrollIntoViewIfNeeded();
      const rect = await option.boundingBox();
      if (!rect) throw new Error(`Missing ${key} radio option`);
      await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2 + PROBE);
      await expect(option).toHaveAttribute('aria-checked', 'true');
    }
  });

  test('each neighbouring Button’s centre still hits the Button', async ({ page }) => {
    await openReach(page);
    for (const { key } of BASELINE) {
      const column = page.getByTestId(`reach-${key}`);
      for (const name of ['Before', 'After']) {
        const button = column.getByRole('button', { name, exact: true });
        await button.scrollIntoViewIfNeeded();
        expect(await hitAt(button, 0), `${key} ${name} Button`).toBe(true);
      }
    }
  });

  test('the strip and its neighbours keep their geometry at each caption density', async ({
    page,
  }) => {
    await openReach(page);
    await expectLayout(page, 375);
  });
});

test.describe('at 320px with touch', () => {
  test.use({
    viewport: { width: 320, height: 900 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });

  test('only the toolbar scrolls sideways and each keyboard ring fits on the block axis', async ({
    page,
  }) => {
    await openReach(page);
    for (const { key, options: expectedOptions } of BASELINE) {
      const column = page.getByTestId(`reach-${key}`);
      const container = column.locator('.cinder-segmented-control-container');
      const sizes = await container.evaluate((element) => ({
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));
      expect(sizes.scrollHeight, `${key} vertical scroll range`).toBeLessThanOrEqual(
        sizes.clientHeight,
      );
      if (key === 'navigation') expect(sizes.scrollWidth).toBeGreaterThan(sizes.clientWidth);
      else
        expect(sizes.scrollWidth, `${key} sideways scroll range`).toBeLessThanOrEqual(
          sizes.clientWidth,
        );

      const options = column.locator('.cinder-segmented-control-option');
      await column.getByRole('button', { name: 'Before', exact: true }).focus();
      await page.keyboard.press('Tab');
      await expectRingInside(options.first(), `${key} first option`);
      if (key === 'navigation') {
        for (let index = 1; index < expectedOptions.length; index++)
          await page.keyboard.press('Tab');
      } else {
        await page.keyboard.press('End');
      }
      await expectRingInside(options.last(), `${key} last option`);
    }
  });
});

async function expectRingInside(option: Locator, label: string): Promise<void> {
  await expect(option, label).toBeFocused();
  const ring = await option.evaluate((element) => {
    const container = element.closest('.cinder-segmented-control-container');
    if (!container) throw new Error('Missing SegmentedControl scroll box');
    const box = element.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    const style = getComputedStyle(container);
    const width = Number.parseFloat(
      getComputedStyle(element).getPropertyValue('--cinder-ring-width'),
    );
    return {
      focusVisible: element.matches(':focus-visible'),
      width,
      optionTop: box.top,
      optionBottom: box.bottom,
      // Padding-box edges on the block axis.
      top: bounds.top + Number.parseFloat(style.borderTopWidth),
      bottom: bounds.bottom - Number.parseFloat(style.borderBottomWidth),
    };
  });
  expect(ring.focusVisible, label).toBe(true);
  expect(ring.width, label).toBeGreaterThan(0);
  expect(ring.optionTop - ring.width, `${label} top ring`).toBeGreaterThanOrEqual(
    ring.top - TOLERANCE,
  );
  expect(ring.optionBottom + ring.width, `${label} bottom ring`).toBeLessThanOrEqual(
    ring.bottom + TOLERANCE,
  );
}

test.describe('at 1280px with a fine pointer', () => {
  test.use({
    viewport: { width: 1280, height: 900 },
    hasTouch: false,
    isMobile: false,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });

  test('each caption density preserves the strip geometry and scroll-box styles', async ({
    page,
  }) => {
    await openReach(page);
    expect(await page.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(true);
    await expectLayout(page, 1280);
  });
});
