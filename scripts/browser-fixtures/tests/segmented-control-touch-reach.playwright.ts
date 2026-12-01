/// <reference lib="dom" />
/**
 * COR-2807: under a coarse pointer each `SegmentedControl` option keeps the 44px hit area Cinder
 * draws around it inside the control's scroll box. The container's `overflow-x: auto` clips its
 * block axis too, scrolling or not, so before the change the area was cut at the container's
 * padding box. The container now pads its block axis to reach the area and hands the padding back
 * with a negative margin, so nothing moves.
 *
 * Measured on the `segmented-control` assertion fixture with `?touchReach=1`, which leaves the
 * default fixture's baselines alone: five controls, each in a 343px column between two 24px Buttons
 * 8px away. The attached `sm`, attached `md`, tab list and detached `md` controls fit their column;
 * the `navigation` toolbar control is wider and scrolls.
 *
 * The layout pins are the values measured on main's CSS, which stands in for `efa40afc17` (CI run
 * 46302271058 of the probe branch), relative to each control, because the container's padding is
 * what changes and its negative margin cancels it: heights, widths, the option offset inside the
 * control, and the distance to the Button above (the visible label row is between them) and below.
 *
 * A press is read without scrolling a container vertically: `scrollIntoView` scrolls every
 * scrollable ancestor, and a container with a hit area overflowing its block axis would then show
 * area it clips at rest. Each Button sits clear of the options pressed, because a Button's own
 * 44px area wins a press where the two overlap.
 */

import { expect, test, type Page } from '@playwright/test';

import { fixtureRoute } from './layout-fixture.ts';

/** Measured on main's CSS at 375px touch, 320px touch and 1280px fine (relative to the control). */
const CONTROLS = [
  {
    key: 'attached-sm',
    controlWidth: 180.421875,
    controlHeight: 28,
    optionWidths: [64.265625, 62.828125, 51.328125],
    optionHeight: 26,
    optionOffset: 1,
  },
  {
    key: 'attached-md',
    controlWidth: 189.265625,
    controlHeight: 32,
    optionWidths: [67.609375, 66.0625, 53.59375],
    optionHeight: 30,
    optionOffset: 1,
  },
  {
    key: 'navigation',
    controlWidth: 378.25,
    controlHeight: 28,
    optionWidths: [46.296875, 60.1875, 58.734375, 77.953125, 70.734375, 62.34375],
    optionHeight: 26,
    optionOffset: 1,
  },
  {
    key: 'tablist',
    controlWidth: 187.265625,
    controlHeight: 30,
    optionWidths: [67.609375, 66.0625, 53.59375],
    optionHeight: 30,
    optionOffset: 0,
  },
  {
    key: 'detached-md',
    controlWidth: 177.265625,
    controlHeight: 32,
    optionWidths: [61.609375, 60.0625, 47.59375],
    optionHeight: 32,
    optionOffset: 0,
  },
] as const;
type Key = (typeof CONTROLS)[number]['key'];

const TOLERANCE = 0.5;
const BUTTON_HEIGHT = 24;
/** From the Button above to the control: the label row (19.5px and an 8px gap) and the 8px space. */
const SPACE_ABOVE = 35.5;
/** From the control to the Button below. */
const SPACE_BELOW = 8;
/** The container's ring room: 2px of ring and 1px of offset, the padding and margin at a fine pointer. */
const RING_ROOM = 3;
/** A press this far above and below an option's centre sits inside its 44px area. */
const PROBE = 20;

async function openReach(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixtureRoute('segmented-control')}&touchReach=1`, { waitUntil: 'load' });
  await page.getByTestId('touch-reach').waitFor({ state: 'visible' });
}

type Reach = {
  index: number;
  centre: string;
  above: string;
  below: string;
  paddingBlock: string;
  after: number;
};

/** What a press at the centre and 20px above and below each probed option lands on. */
async function readReach(page: Page, key: Key): Promise<Reach[]> {
  const options = page.locator(`#reach-${key} .cinder-segmented-control-option`);
  const count = await options.count();
  // The first, middle and last option; a tab list's selected tab draws its indicator where the
  // hit area would be, so it is not probed.
  const wanted = [0, Math.floor(count / 2), count - 1].filter(
    (index, at, all) => all.indexOf(index) === at,
  );
  const reaches: Reach[] = [];
  for (const index of wanted) {
    const option = options.nth(index);
    if (key === 'tablist' && (await option.getAttribute('data-cinder-selected')) !== null) continue;
    reaches.push({
      index,
      ...(await option.evaluate((element, probe) => {
        const container = element.closest('.cinder-segmented-control-container');
        if (!(container instanceof HTMLElement)) throw new Error('No container.');
        // Bring the option into the container's inline range by scrolling it sideways only, and
        // the page vertically; never the container's block axis.
        const bounds = container.getBoundingClientRect();
        const before = element.getBoundingClientRect();
        if (before.left < bounds.left) container.scrollLeft -= bounds.left - before.left + 4;
        else if (before.right > bounds.right)
          container.scrollLeft += before.right - bounds.right + 4;
        globalThis.scrollBy(0, element.getBoundingClientRect().top - globalThis.innerHeight / 2);
        const box = element.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const describe = (at: number): string => {
          const hit = document.elementFromPoint(x, at);
          if (hit === null) return 'nothing';
          if (element.contains(hit)) return 'option';
          return `${hit.tagName.toLowerCase()}.${hit.className}`;
        };
        return {
          centre: describe(y),
          above: describe(y - probe),
          below: describe(y + probe),
          paddingBlock: getComputedStyle(container).paddingBottom,
          after: Number.parseFloat(getComputedStyle(element, '::after').height),
        };
      }, PROBE)),
    });
  }
  return reaches;
}

test.describe('at 375px with touch', () => {
  test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  test('a press 20px above and below the centre of each option lands on it', async ({ page }) => {
    await openReach(page, 375);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    for (const { key } of CONTROLS) {
      const reaches = await readReach(page, key);
      expect(reaches.length, `${key} probed options`).toBeGreaterThanOrEqual(2);
      for (const reach of reaches) {
        expect(reach, `${key} option ${reach.index}`).toMatchObject({
          centre: 'option',
          above: 'option',
          below: 'option',
        });
      }
    }
  });

  test('the neighbouring Buttons keep their faces', async ({ page }) => {
    await openReach(page, 375);
    for (const { key } of CONTROLS) {
      const column = page.getByTestId(`reach-${key}`);
      for (const name of ['Before', 'After']) {
        const button = column.getByRole('button', { name, exact: true });
        await button.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        const lands = await button.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return hit !== null && element.contains(hit);
        });
        expect(lands, `${key}: ${name} Button`).toBe(true);
      }
    }
  });

  test('the layout is the one main holds', async ({ page }) => {
    await openReach(page, 375);
    await expectLayout(page, '375px touch');
  });
});

test.describe('at 320px with touch', () => {
  test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  test('no scroll box gains a vertical range, and the focus ring is not clipped', async ({
    page,
  }) => {
    await openReach(page, 320);
    for (const { key } of CONTROLS) {
      const container = page
        .locator(`#reach-${key}`)
        .locator('xpath=ancestor::*[contains(@class, "cinder-segmented-control-container")][1]');
      const sizes = await container.evaluate((element) => ({
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));
      expect(sizes.scrollHeight, `${key} scrolls vertically`).toBeLessThanOrEqual(
        sizes.clientHeight,
      );
      // Only the toolbar control is wider than its column.
      if (key === 'navigation') expect(sizes.scrollWidth).toBeGreaterThan(sizes.clientWidth);
      else {
        expect(sizes.scrollWidth, `${key} scrolls sideways`).toBeLessThanOrEqual(sizes.clientWidth);
      }

      const options = page.locator(`#reach-${key} .cinder-segmented-control-option`);
      const count = await options.count();
      // A key press first, so a programmatic focus matches `:focus-visible` as a keyboard user's.
      await page.keyboard.press('Tab');
      for (const index of [0, count - 1]) {
        await options.nth(index).focus();
        const ring = await options.nth(index).evaluate((option) => {
          const box = option.closest('.cinder-segmented-control-container');
          if (!(box instanceof HTMLElement)) throw new Error('No container.');
          const optionBox = option.getBoundingClientRect();
          const bounds = box.getBoundingClientRect();
          const style = getComputedStyle(box);
          const width = Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue('--cinder-ring-width'),
          );
          // The padding box: the border box inset by the container's borders.
          const top = bounds.top + Number.parseFloat(style.borderTopWidth);
          const bottom = bounds.bottom - Number.parseFloat(style.borderBottomWidth);
          return { width, optionTop: optionBox.top, optionBottom: optionBox.bottom, top, bottom };
        });
        expect(ring.width, `${key} ring width`).toBeGreaterThan(0);
        expect(
          ring.optionTop - ring.width,
          `${key} option ${index} ring above`,
        ).toBeGreaterThanOrEqual(ring.top - TOLERANCE);
        expect(
          ring.optionBottom + ring.width,
          `${key} option ${index} ring below`,
        ).toBeLessThanOrEqual(ring.bottom + TOLERANCE);
      }
    }
  });
});

test.describe('at 1280px with a fine pointer', () => {
  test('the layout is unchanged and the container keeps its ring-room padding and margin', async ({
    page,
  }) => {
    await openReach(page, 1280);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
    await expectLayout(page, '1280px');
    for (const { key } of CONTROLS) {
      const computed = await page.locator(`#reach-${key}`).evaluate((element) => {
        const container = element.closest('.cinder-segmented-control-container');
        if (container === null) throw new Error('No container.');
        const style = getComputedStyle(container);
        return {
          paddingBlock: [style.paddingTop, style.paddingBottom],
          marginBlock: [style.marginTop, style.marginBottom],
          overflowX: style.overflowX,
          overflowY: style.overflowY,
        };
      });
      expect(computed.paddingBlock, `${key} padding-block`).toEqual([
        `${RING_ROOM}px`,
        `${RING_ROOM}px`,
      ]);
      expect(computed.marginBlock, `${key} margin-block`).toEqual([
        `${-RING_ROOM}px`,
        `${-RING_ROOM}px`,
      ]);
      expect([computed.overflowX, computed.overflowY], `${key} overflow`).toEqual(['auto', 'auto']);
    }
  });
});

/** The control and option sizes, and the spaces to the Buttons above and below, as on main. */
async function expectLayout(page: Page, where: string): Promise<void> {
  for (const spec of CONTROLS) {
    const read = await page.getByTestId(`reach-${spec.key}`).evaluate((column, id) => {
      const strip = document.getElementById(id);
      if (strip === null) throw new Error(`${id} is missing.`);
      const buttons = Array.from(column.querySelectorAll('button')).filter(
        (candidate) => !candidate.classList.contains('cinder-segmented-control-option'),
      );
      const before = buttons[0]!.getBoundingClientRect();
      const after = buttons[1]!.getBoundingClientRect();
      const box = strip.getBoundingClientRect();
      const options = Array.from(strip.querySelectorAll('.cinder-segmented-control-option'));
      return {
        beforeHeight: before.height,
        afterHeight: after.height,
        controlWidth: box.width,
        controlHeight: box.height,
        optionWidths: options.map((element) => element.getBoundingClientRect().width),
        optionHeights: options.map((element) => element.getBoundingClientRect().height),
        optionOffset: options[0]!.getBoundingClientRect().top - box.top,
        spaceAbove: box.top - before.bottom,
        spaceBelow: after.top - box.bottom,
      };
    }, `reach-${spec.key}`);
    const at = `${where} ${spec.key}`;
    const near = (actual: number, expected: number, what: string): void => {
      expect(
        Math.abs(actual - expected),
        `${at} ${what} ${actual}, expected ${expected}`,
      ).toBeLessThanOrEqual(TOLERANCE);
    };
    near(read.beforeHeight, BUTTON_HEIGHT, 'Button above height');
    near(read.afterHeight, BUTTON_HEIGHT, 'Button below height');
    near(read.controlWidth, spec.controlWidth, 'control width');
    near(read.controlHeight, spec.controlHeight, 'control height');
    near(read.optionOffset, spec.optionOffset, 'option offset');
    expect(read.optionWidths.length, `${at} option count`).toBe(spec.optionWidths.length);
    read.optionWidths.forEach((width, index) =>
      near(width, spec.optionWidths[index]!, `option ${index} width`),
    );
    for (const height of read.optionHeights) near(height, spec.optionHeight, 'option height');
    near(read.spaceAbove, SPACE_ABOVE, 'space above');
    near(read.spaceBelow, SPACE_BELOW, 'space below');
  }
}
