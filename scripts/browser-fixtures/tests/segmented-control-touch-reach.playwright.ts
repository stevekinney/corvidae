/// <reference lib="dom" />
/**
 * COR-2807: under a coarse pointer each `SegmentedControl` option keeps the 44px hit area Cinder
 * draws around it inside the control's scroll box. The container's `overflow-x: auto` clips its
 * block axis too, scrolling or not, so before the change the area was cut at the container's
 * padding box (about 34px at `sm` and 38px at `md`). The container now pads its block axis to
 * reach the area and hands the padding back with a negative margin, so nothing moves.
 *
 * Measured on the `segmented-control` assertion fixture with `?touchReach=1`, which leaves the
 * default fixture's baselines alone: five controls, each in a 343px column between two 24px Buttons
 * 8px away. The attached `sm`, attached `md`, tab list and detached `md` controls fit their column;
 * the `navigation` toolbar control is wider and scrolls.
 *
 * The layout pins are the heights the control tiers hold and the fixture's 8px spaces, which are
 * the values before the change because the padding and margin cancel. A press 20px above and below
 * an option's centre sits inside the 44px area with a 2px margin.
 */

import { expect, test, type Page } from '@playwright/test';

import { fixtureRoute, setFixtureWidth } from './layout-fixture.ts';

const CONTROLS = [
  { key: 'attached-sm', control: 28, option: 26 },
  { key: 'attached-md', control: 32, option: 30 },
  { key: 'navigation', control: 28, option: 26 },
  { key: 'tablist', control: 30, option: 30 },
  { key: 'detached-md', control: 32, option: 32 },
] as const;
type Key = (typeof CONTROLS)[number]['key'];

const TOLERANCE = 0.5;
/** The 24px Buttons around each control and the 8px of space between them and it. */
const BUTTON_HEIGHT = 24;
const SPACE = 8;
/** A press this far above and below an option's centre sits inside its 44px area. */
const PROBE = 20;

async function openReach(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixtureRoute('segmented-control')}&touchReach=1`, { waitUntil: 'load' });
  await page.getByTestId('touch-reach').waitFor({ state: 'visible' });
  // A 375px phone with 16px gutters leaves each column 343px.
  for (const { key } of CONTROLS) await setFixtureWidth(page.getByTestId(`reach-${key}`), '343px');
}

type Reach = { index: number; centre: boolean; above: boolean; below: boolean };

/** What a press at the centre and 20px above and below each probed option lands on. */
async function readReach(page: Page, key: Key): Promise<Reach[]> {
  const options = page.locator(`#reach-${key} .cinder-segmented-control-option`);
  const count = await options.count();
  // The first, middle and last option; a tab list's selected tab draws its indicator where the
  // hit area would be, so it is not probed.
  const wanted = [0, Math.floor(count / 2), count - 1].filter((index, at, all) => {
    return all.indexOf(index) === at;
  });
  const reaches: Reach[] = [];
  for (const index of wanted) {
    const option = options.nth(index);
    if (key === 'tablist' && (await option.getAttribute('data-cinder-selected')) !== null) continue;
    await option.evaluate((element) =>
      element.scrollIntoView({ block: 'center', inline: 'nearest' }),
    );
    reaches.push({
      index,
      ...(await option.evaluate((element, probe) => {
        const box = element.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const lands = (at: number) => {
          const hit = document.elementFromPoint(x, at);
          return hit !== null && element.contains(hit);
        };
        return { centre: lands(y), above: lands(y - probe), below: lands(y + probe) };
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
      for (const reach of reaches)
        expect(reach, `${key} option ${reach.index}`).toEqual({
          index: reach.index,
          centre: true,
          above: true,
          below: true,
        });
    }
  });

  test('the neighbouring Buttons keep their faces', async ({ page }) => {
    await openReach(page, 375);
    for (const { key } of CONTROLS) {
      const column = page.getByTestId(`reach-${key}`);
      for (const position of ['Before', 'After']) {
        const button = column.getByRole('button', { name: new RegExp(`^${position} `) });
        await button.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        const lands = await button.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return hit !== null && element.contains(hit);
        });
        expect(lands, `${key}: ${position} Button`).toBe(true);
      }
    }
  });

  test('the layout is the one the control tiers hold', async ({ page }) => {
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
      else
        expect(sizes.scrollWidth, `${key} scrolls sideways`).toBeLessThanOrEqual(sizes.clientWidth);

      const options = page.locator(`#reach-${key} .cinder-segmented-control-option`);
      const count = await options.count();
      // A key press first, so a programmatic focus matches `:focus-visible` as a keyboard user's.
      await page.keyboard.press('Tab');
      for (const index of [0, count - 1]) {
        await options.nth(index).focus();
        const ring = await options.nth(index).evaluate((option) => {
          const container = option.closest('.cinder-segmented-control-container');
          if (!(container instanceof HTMLElement)) throw new Error('No container.');
          const box = option.getBoundingClientRect();
          const bounds = container.getBoundingClientRect();
          const style = getComputedStyle(container);
          const width = Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue('--cinder-ring-width'),
          );
          // The padding box: the border box inset by the container's borders.
          const top = bounds.top + Number.parseFloat(style.borderTopWidth);
          const bottom = bounds.bottom - Number.parseFloat(style.borderBottomWidth);
          return { width, optionTop: box.top, optionBottom: box.bottom, top, bottom };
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
    // The ring room is the ring width plus the larger of the ring offset and 1px.
    const expected = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const width = Number.parseFloat(root.getPropertyValue('--cinder-ring-width'));
      const offset = Number.parseFloat(root.getPropertyValue('--cinder-ring-offset')) || 0;
      return width + Math.max(offset, 1);
    });
    for (const { key } of CONTROLS) {
      const computed = await page.locator(`#reach-${key}`).evaluate((element) => {
        const container = element.closest('.cinder-segmented-control-container');
        if (container === null) throw new Error('No container.');
        const style = getComputedStyle(container);
        return {
          paddingBlock: [style.paddingTop, style.paddingBottom],
          marginBlock: [style.marginTop, style.marginBottom],
          overflowX: style.overflowX,
        };
      });
      expect(computed.paddingBlock, `${key} padding-block`).toEqual([
        `${expected}px`,
        `${expected}px`,
      ]);
      expect(computed.marginBlock, `${key} margin-block`).toEqual([
        `${-expected}px`,
        `${-expected}px`,
      ]);
      expect(computed.overflowX, `${key} overflow-x`).toBe('auto');
    }
  });
});

/** The control and option heights and the 8px spaces around each control. */
async function expectLayout(page: Page, where: string): Promise<void> {
  for (const { key, control, option } of CONTROLS) {
    const read = await page.getByTestId(`reach-${key}`).evaluate((column, id) => {
      const strip = document.getElementById(id);
      if (strip === null) throw new Error(`${id} is missing.`);
      const buttons = Array.from(column.querySelectorAll('button')).filter(
        (candidate) => !candidate.classList.contains('cinder-segmented-control-option'),
      );
      const before = buttons[0]!.getBoundingClientRect();
      const after = buttons[1]!.getBoundingClientRect();
      const box = strip.getBoundingClientRect();
      return {
        before: before.height,
        control: box.height,
        options: Array.from(strip.querySelectorAll('.cinder-segmented-control-option')).map(
          (element) => element.getBoundingClientRect().height,
        ),
        spaceAbove: box.top - before.bottom,
        spaceBelow: after.top - box.bottom,
      };
    }, `reach-${key}`);
    const at = `${where} ${key}`;
    expect(
      Math.abs(read.before - BUTTON_HEIGHT),
      `${at} Button height ${read.before}`,
    ).toBeLessThanOrEqual(TOLERANCE);
    expect(
      Math.abs(read.control - control),
      `${at} control height ${read.control}`,
    ).toBeLessThanOrEqual(TOLERANCE);
    for (const height of read.options) {
      expect(Math.abs(height - option), `${at} option height ${height}`).toBeLessThanOrEqual(
        TOLERANCE,
      );
    }
    expect(
      Math.abs(read.spaceAbove - SPACE),
      `${at} space above ${read.spaceAbove}`,
    ).toBeLessThanOrEqual(TOLERANCE);
    expect(
      Math.abs(read.spaceBelow - SPACE),
      `${at} space below ${read.spaceBelow}`,
    ).toBeLessThanOrEqual(TOLERANCE);
  }
}
